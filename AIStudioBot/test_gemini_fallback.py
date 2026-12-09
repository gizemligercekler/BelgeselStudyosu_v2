import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

# Ensure AIStudioBot modules resolve regardless of working directory
BOT_DIR = Path(__file__).resolve().parent
if str(BOT_DIR) not in sys.path:
    sys.path.insert(0, str(BOT_DIR))

import bot
import config
from ai_studio_driver import AIStudioDriver
from fallback_policy import (
    FallbackKararMotoru,
    GEMINI_WIDE_16_9_EKI,
    gecici_hata_tespit_et,
    gemini_web_prompt_hazirla,
    kota_hatasi_tespit_et,
)
from gemini_driver import GeminiDriver


FAKE_JPEG_BYTES = b"\xff\xd8\xff\xe0" + (b"0" * 12_500)


class FakeImageDriver:
    def __init__(self, platform: str, script: list, connect_error: Exception = None):
        self.platform = platform
        self.script = list(script)
        self.connect_error = connect_error
        self.connected = False
        self.closed_count = 0
        self.connect_count = 0
        self.prepared_resolutions = []
        self.received_prompts = []
        self.refresh_count = 0
        self.saved_paths = []

    def baglan(self) -> None:
        self.connect_count += 1
        if self.connect_error is not None:
            raise self.connect_error
        self.connected = True

    def kapat(self) -> None:
        self.connected = False
        self.closed_count += 1

    def sayfayi_zorla_yenile(self) -> None:
        self.refresh_count += 1

    def sayfayi_yenile_ve_hazirla(
        self,
        cozunurluk: str = "1K",
        en_boy_orani: str = "16:9",
        hazirlik_zaman_asimi_sn: float = 25.0,
    ) -> None:
        self.prepared_resolutions.append(cozunurluk)

    def prompt_gonder_ve_bekle(self, prompt: str, zaman_asimi_sn: int = 120):
        self.received_prompts.append(prompt)
        if not self.script:
            return "BASARILI", f"{self.platform} ok"
        return self.script.pop(0)

    def son_gorseli_kaydet(self, hedef_taban_yolu: Path):
        hedef_taban_yolu.parent.mkdir(parents=True, exist_ok=True)
        out = hedef_taban_yolu.with_suffix(".jpg")
        out.write_bytes(FAKE_JPEG_BYTES)
        self.saved_paths.append(out)
        return out, f"{self.platform} mock"


class TestRateLimitAndFallbackPolicy(unittest.TestCase):
    def test_detects_all_required_en_and_tr_rate_limit_patterns(self):
        samples = [
            "Error: Rate Limit exceeded for model Nano Banana 2.1",
            "You exceeded your current QUOTA. Please check your plan.",
            "RESOURCE EXHAUSTED: image generation unavailable",
            "HTTP 429 Too Many Requests",
            "Status code 429 from backend",
            "Daily limit reached for image generation",
            "Limit reached — try again later",
            "Usage limit has been exceeded",
            "Request exceeded allowed tier",
            "Günlük KOTA doldu, yarın deneyin",
            "Görsel üretim limitine ulaşıldı!",
            "LİMİTİNE ULAŞILDI - bekleyin",
            "Çok fazla istek, lütfen daha sonra tekrar deneyin.",
            "Sınırına ulaşıldı (görsel)",
        ]
        for msg in samples:
            with self.subTest(msg=msg):
                detected = kota_hatasi_tespit_et([msg])
                self.assertIsNotNone(detected, f"Should detect rate limit in: {msg!r}")

    def test_does_not_false_positive_on_normal_messages_or_embedded_429(self):
        benign = [
            "Image generated successfully (1408x768)",
            "Gobeklitepe megalithic temple dated to 9429 BCE",
            "Model finished cleanly",
            "",
        ]
        self.assertIsNone(kota_hatasi_tespit_et(benign))

    def test_fallback_state_machine_transitions(self):
        # 1) Explicit KOTA_DOLDU triggers immediately
        m1 = FallbackKararMotoru(baslangic_platformu="aistudio")
        self.assertEqual(m1.hata_degerlendir("KOTA_DOLDU", ayni_gorsel_hata_sayisi=0), "kota_limiti")
        m1.gemini_yedegine_gec("kota_limiti")
        self.assertTrue(m1.fallback_kullanildi)
        self.assertEqual(m1.aktif_platform, "gemini")
        # Already on Gemini -> should NOT trigger fallback again
        self.assertIsNone(m1.hata_degerlendir("KOTA_DOLDU", ayni_gorsel_hata_sayisi=0))

        # 2) Silent 2x failure on same image triggers immediately
        m2 = FallbackKararMotoru(baslangic_platformu="aistudio")
        self.assertEqual(
            m2.hata_degerlendir("HATA", ayni_gorsel_hata_sayisi=2),
            "ayni_gorsel_2x_hata",
        )

        # 3) Consecutive 2x failure across scenes triggers fallback, success resets counter
        m3 = FallbackKararMotoru(baslangic_platformu="aistudio")
        self.assertIsNone(m3.hata_degerlendir("HATA", ayni_gorsel_hata_sayisi=1))
        m3.basarili_kaydet()
        self.assertIsNone(m3.hata_degerlendir("HATA", ayni_gorsel_hata_sayisi=1))
        self.assertEqual(
            m3.hata_degerlendir("HATA", ayni_gorsel_hata_sayisi=1),
            "ardisik_2x_hata",
        )

        # 4) Starting directly on gemini never triggers fallback
        m4 = FallbackKararMotoru(baslangic_platformu="gemini")
        self.assertIsNone(m4.hata_degerlendir("KOTA_DOLDU"))
        self.assertIsNone(m4.hata_degerlendir("HATA", ayni_gorsel_hata_sayisi=2))

    def test_gemini_web_prompt_prepares_clean_16_9_documentary_prompt(self):
        raw = "Cinematic film still of Gobeklitepe T-shaped pillars at sunrise, 16:9 widescreen, 2K resolution"
        prepared = gemini_web_prompt_hazirla(raw, en_boy_orani="16:9", cozunurluk="2K")
        self.assertIn(GEMINI_WIDE_16_9_EKI, prepared)
        self.assertIn("edge-to-edge", prepared)
        self.assertIn("no borders, no watermark, no text", prepared)
        self.assertNotIn("film still", prepared.lower())
        self.assertNotIn("2k resolution", prepared.lower())
        self.assertNotIn("resolution", prepared.lower())
        self.assertTrue(prepared.startswith("Create a widescreen 16:9 documentary photograph:"))

        # GeminiDriver._promptu_hazirla matches helper output
        drv = GeminiDriver()
        self.assertEqual(drv._promptu_hazirla(raw), prepared)


class TestGeminiTransientErrorRetry(unittest.TestCase):
    EN = "I encountered an error doing what you asked. Could you try again?"

    def test_prompt_has_no_resolution_and_clean_16_9(self):
        for coz in ("2K", "4K"):
            p = gemini_web_prompt_hazirla("Aerial view of ruins, 4K resolution", cozunurluk=coz)
            self.assertNotIn("2K resolution", p)
            self.assertNotIn("4K", p)
            self.assertIn("16:9", p)
            self.assertTrue(p.endswith("no borders, no watermark, no text."))

    def test_transient_error_detected_without_quota_confusion(self):
        for txt in (
            self.EN,
            "Something went wrong. Please try again.",
            "Bir hata oluştu, lütfen tekrar deneyin.",
            "I'm unable to generate that image",
            "Sorry, I couldn't create the image",
        ):
            self.assertIsNotNone(gecici_hata_tespit_et([txt]), txt)
            self.assertIsNone(kota_hatasi_tespit_et([txt]), txt)
        self.assertIsNone(gecici_hata_tespit_et(["You've reached your daily limit. Try again later."]))
        self.assertIsNone(gecici_hata_tespit_et(["Here is your image"]))

    def _driver(self, script):
        drv = GeminiDriver()
        drv.page = mock.MagicMock()
        drv._tek_deneme_gonder_ve_bekle = mock.MagicMock(side_effect=list(script))
        drv._tekrar_dene_butonuna_tikla = mock.MagicMock(return_value=False)
        drv.sayfayi_yenile_ve_hazirla = mock.MagicMock()
        return drv

    def test_retry_recovers_scene_after_transient_error(self):
        drv = self._driver([("GECICI_HATA", "err"), ("BASARILI", "ok")])
        with mock.patch("gemini_driver.time.sleep") as slp, redirect_stdout(io.StringIO()):
            durum, _ = drv.prompt_gonder_ve_bekle("scene")
        self.assertEqual(durum, "BASARILI")
        self.assertEqual(drv._tek_deneme_gonder_ve_bekle.call_count, 2)
        waits = [c.args[0] for c in slp.call_args_list]
        self.assertEqual(waits, [12, 8])

    def test_try_again_button_used_when_available(self):
        drv = self._driver([("GECICI_HATA", "err")])
        drv._tekrar_dene_butonuna_tikla.return_value = True
        drv._yanit_bekle = mock.MagicMock(return_value=("BASARILI", "ok"))
        drv._mevcut_resim_srclerini_al = mock.MagicMock(return_value=set())
        with mock.patch("gemini_driver.time.sleep"), redirect_stdout(io.StringIO()):
            durum, _ = drv.prompt_gonder_ve_bekle("scene")
        self.assertEqual(durum, "BASARILI")
        drv.sayfayi_yenile_ve_hazirla.assert_not_called()

    def test_gives_up_after_three_attempts_with_increasing_wait(self):
        drv = self._driver([("GECICI_HATA", "e")] * 3)
        with mock.patch("gemini_driver.time.sleep") as slp, redirect_stdout(io.StringIO()):
            durum, _ = drv.prompt_gonder_ve_bekle("scene")
        self.assertEqual(durum, "HATA")
        self.assertEqual(drv._tek_deneme_gonder_ve_bekle.call_count, 3)
        self.assertEqual([c.args[0] for c in slp.call_args_list], [12, 20])

    def test_quota_is_not_retried(self):
        drv = self._driver([("KOTA_DOLDU", "q")])
        with mock.patch("gemini_driver.time.sleep"), redirect_stdout(io.StringIO()):
            durum, _ = drv.prompt_gonder_ve_bekle("scene")
        self.assertEqual(durum, "KOTA_DOLDU")
        self.assertEqual(drv._tek_deneme_gonder_ve_bekle.call_count, 1)

    def test_aspect_ratio_selection_survives_missing_menu(self):
        drv = GeminiDriver()
        drv.page = mock.MagicMock()
        drv._aspect_ratio_butonu_bul = mock.MagicMock(return_value=None)
        self.assertFalse(drv._aspect_ratio_16_9_sec())


class TestIsolatedTimelineFallbackWorkflow(unittest.TestCase):
    def _build_temp_project(self, tmp_dir: Path, existing_count: int = 50, missing_orders=None):
        if missing_orders is None:
            missing_orders = [85, 87, 89, 91, 95, 96, 100]
        images_dir = tmp_dir / "media" / "images"
        images_dir.mkdir(parents=True, exist_ok=True)

        scenes = []
        for idx in range(1, existing_count + 1):
            fname = f"{idx:03d}_Existing_Scene_{idx}.jpg"
            (images_dir / fname).write_bytes(FAKE_JPEG_BYTES)
            scenes.append(
                {
                    "id": f"scene_{idx}",
                    "orderNumber": idx,
                    "title": f"Existing Scene {idx}",
                    "mediaType": "ai_image",
                    "imagePrompt": f"Documentary view of ancient site {idx}",
                    "status": "ready",
                    "filename": f"media/images/{fname}",
                    "imagePath": f"media/images/{fname}",
                    "startSec": float((idx - 1) * 5),
                    "endSec": float(idx * 5),
                }
            )

        for order in missing_orders:
            scenes.append(
                {
                    "id": f"scene_{order}",
                    "orderNumber": order,
                    "title": f"Missing Scene {order}",
                    "mediaType": "ai_image",
                    "imagePrompt": f"Carved limestone pillar scene {order}",
                    "status": "pending",
                    "startSec": float((order - 1) * 5),
                    "endSec": float(order * 5),
                }
            )

        timeline_path = tmp_dir / "timeline.json"
        timeline_path.write_text(json.dumps({"scenes": scenes}, indent=2), encoding="utf-8")
        return timeline_path

    def test_resume_safe_and_explicit_rate_limit_fallback_to_gemini_web(self):
        with tempfile.TemporaryDirectory() as tmp:
            project_dir = Path(tmp)
            timeline_path = self._build_temp_project(project_dir, existing_count=50)

            # AI Studio succeeds for #85 and #87, then hits KOTA_DOLDU on #89
            ai_driver = FakeImageDriver(
                "aistudio",
                script=[
                    ("BASARILI", "ok 85"),
                    ("BASARILI", "ok 87"),
                    ("KOTA_DOLDU", "Kota / limit uyarisi algilandi: 429 rate limit exceeded"),
                ],
            )
            gemini_driver = FakeImageDriver("gemini", script=[])
            events = []

            orig_ai_close = ai_driver.kapat
            orig_gem_connect = gemini_driver.baglan

            def track_ai_close():
                events.append("ai_close")
                orig_ai_close()

            def track_gem_connect():
                events.append("gemini_connect")
                orig_gem_connect()

            ai_driver.kapat = track_ai_close
            gemini_driver.baglan = track_gem_connect

            def fake_factory(platform: str):
                if platform == "gemini":
                    return gemini_driver, "Gemini Web (Neon Medium)", "2K", "4K"
                return ai_driver, "AI Studio (Nano Banana 2.1)", "1K", "2K"

            buf = io.StringIO()
            with (
                mock.patch.object(bot, "_resim_surucusu_olustur", side_effect=fake_factory),
                mock.patch.object(bot, "turkceye_cevir", return_value="(mock tr)"),
                mock.patch.object(bot, "bip_cal"),
                mock.patch.object(bot.time, "sleep"),
                redirect_stdout(buf),
            ):
                summary = bot._timeline_v2_akisi(
                    timeline_yolu=timeline_path,
                    gorev="images",
                    image_platform="aistudio",
                    mode="auto",
                    etkilesimli=False,
                )

            out = buf.getvalue()
            # 50 existing files were skipped (only 7 missing were ever touched: 2 by AI Studio + 5 by Gemini)
            self.assertEqual(len(ai_driver.saved_paths), 2)
            self.assertEqual(len(gemini_driver.saved_paths), 5)
            # AI Studio Playwright session closed BEFORE Gemini Web connected
            self.assertIn("ai_close", events)
            self.assertIn("gemini_connect", events)
            self.assertLess(events.index("ai_close"), events.index("gemini_connect"))
            # Exact transparent console logs
            self.assertIn(
                "[AIStudioBot] Nano Banana 2.1 limiti tespit edildi → gemini.google.com yedeğine geçiliyor (kalan: 5 görsel)...",
                out,
            )
            self.assertIn("[AIStudioBot] [Gemini Web] Görsel üretildi (1/5):", out)
            self.assertIn("[AIStudioBot] [Gemini Web] Görsel üretildi (5/5):", out)
            self.assertIn("[AIStudioBot] Özet: 57/57 hazır · 0 eksik · Gemini Web yedeği kullanıldı", out)

            self.assertEqual(summary["total"], 57)
            self.assertEqual(summary["ready"], 57)
            self.assertEqual(summary["missing"], 0)
            self.assertTrue(summary["fallback_used"])
            self.assertEqual(summary["fallback_reason"], "kota_limiti")

            # Verify timeline.json updated all 7 missing scenes to ready
            updated = json.loads(timeline_path.read_text(encoding="utf-8"))
            ready_scenes = [s for s in updated["scenes"] if s["status"] == "ready"]
            self.assertEqual(len(ready_scenes), 57)

    def test_silent_2x_failure_triggers_gemini_fallback_without_skipping_scene(self):
        with tempfile.TemporaryDirectory() as tmp:
            project_dir = Path(tmp)
            timeline_path = self._build_temp_project(
                project_dir,
                existing_count=2,
                missing_orders=[85, 87],
            )
            # Small corrupt (<10 KB) file for scene 85 must NOT be skipped
            (project_dir / "media" / "images" / "085_Missing_Scene_85.jpg").write_bytes(b"corrupt")

            # AI Studio fails silently twice on scene #85 (attempt 1 + attempt 2 timeout)
            ai_driver = FakeImageDriver(
                "aistudio",
                script=[
                    ("HATA", "120 saniye icinde gorsel olusmadi."),
                    ("HATA", "AI Studio Run butonu kilitli ve gorsel uretimi baslamadi."),
                ],
            )
            gemini_driver = FakeImageDriver("gemini", script=[])

            def fake_factory(platform: str):
                if platform == "gemini":
                    return gemini_driver, "Gemini Web (Neon Medium)", "2K", "4K"
                return ai_driver, "AI Studio (Nano Banana 2.1)", "1K", "2K"

            buf = io.StringIO()
            with (
                mock.patch.object(bot, "_resim_surucusu_olustur", side_effect=fake_factory),
                mock.patch.object(bot, "turkceye_cevir", return_value="(mock tr)"),
                mock.patch.object(bot, "bip_cal"),
                mock.patch.object(bot.time, "sleep"),
                redirect_stdout(buf),
            ):
                summary = bot._timeline_v2_akisi(
                    timeline_yolu=timeline_path,
                    gorev="images",
                    image_platform="aistudio",
                    mode="auto",
                    etkilesimli=False,
                )

            out = buf.getvalue()
            # Scene #85 was retried on Gemini Web (not skipped!), plus #87 -> 2 images generated on Gemini Web
            self.assertEqual(len(ai_driver.saved_paths), 0)
            self.assertEqual(len(gemini_driver.saved_paths), 2)
            self.assertEqual(summary["ready"], 4)
            self.assertEqual(summary["missing"], 0)
            self.assertTrue(summary["fallback_used"])
            self.assertEqual(summary["fallback_reason"], "ayni_gorsel_2x_hata")
            self.assertIn(
                "[AIStudioBot] Nano Banana 2.1 limiti tespit edildi → gemini.google.com yedeğine geçiliyor (kalan: 2 görsel)...",
                out,
            )

    def test_honest_partial_summary_when_gemini_web_not_logged_in(self):
        with tempfile.TemporaryDirectory() as tmp:
            project_dir = Path(tmp)
            timeline_path = self._build_temp_project(
                project_dir,
                existing_count=50,
                missing_orders=[85, 87, 89, 91, 95, 96, 100],
            )

            ai_driver = FakeImageDriver(
                "aistudio",
                script=[("KOTA_DOLDU", "Quota exceeded")],
            )
            gemini_driver = FakeImageDriver(
                "gemini",
                script=[],
                connect_error=RuntimeError("Gemini Web oturumu açık değil (giriş gerekli)."),
            )

            def fake_factory(platform: str):
                if platform == "gemini":
                    return gemini_driver, "Gemini Web (Neon Medium)", "2K", "4K"
                return ai_driver, "AI Studio (Nano Banana 2.1)", "1K", "2K"

            buf = io.StringIO()
            with (
                mock.patch.object(bot, "_resim_surucusu_olustur", side_effect=fake_factory),
                mock.patch.object(bot, "turkceye_cevir", return_value="(mock tr)"),
                mock.patch.object(bot, "bip_cal"),
                mock.patch.object(bot.time, "sleep"),
                redirect_stdout(buf),
            ):
                summary = bot._timeline_v2_akisi(
                    timeline_yolu=timeline_path,
                    gorev="images",
                    image_platform="aistudio",
                    mode="auto",
                    etkilesimli=False,
                )

            out = buf.getvalue()
            self.assertEqual(summary["total"], 57)
            self.assertEqual(summary["ready"], 50)
            self.assertEqual(summary["missing"], 7)
            self.assertFalse(summary["fallback_used"])
            self.assertIn("[AIStudioBot] Özet: 50/57 hazır · 7 eksik", out)
            self.assertIn("[AIStudioBot] [Gemini Web] Yedek geçiş başarısız:", out)
            self.assertNotIn("tum sahneler tamamlandi", out)


class TestChromeTabHygieneAndRestoreFlags(unittest.TestCase):
    def test_aistudio_to_gemini_opens_gemini_tab_before_closing_old_aistudio_tab(self):
        events = []

        class FakePage:
            def __init__(self, name: str, url: str, ctx):
                self.name = name
                self.url = url
                self.context = ctx
                self.closed = False

            def goto(self, url: str, **kwargs):
                self.url = url
                events.append(f"goto:{self.name}:{url}")

            def close(self):
                self.closed = True
                events.append(f"close:{self.name}")
                if self in self.context.pages:
                    self.context.pages.remove(self)

        class FakeContext:
            def __init__(self):
                self.pages = []

            def new_page(self):
                p = FakePage("new_gemini_tab", "about:blank", self)
                self.pages.append(p)
                events.append("new_page:new_gemini_tab")
                return p

        ctx = FakeContext()
        old_ai_page = FakePage("ai_studio_tab", "https://aistudio.google.com/prompts/new_chat", ctx)
        ctx.pages.append(old_ai_page)

        drv = AIStudioDriver()
        drv.pw = mock.MagicMock()
        drv.browser = mock.MagicMock(contexts=[ctx])
        drv.page = old_ai_page

        drv.kapat(sekmeyi_kapat=True, yedek_url=GeminiDriver.GEMINI_APP_URL)

        # Gemini tab MUST be opened & navigated BEFORE old AI Studio tab is closed so Chrome never dies!
        self.assertIn("new_page:new_gemini_tab", events)
        self.assertIn(f"goto:new_gemini_tab:{GeminiDriver.GEMINI_APP_URL}", events)
        self.assertIn("close:ai_studio_tab", events)
        self.assertLess(events.index("new_page:new_gemini_tab"), events.index("close:ai_studio_tab"))
        self.assertLess(
            events.index(f"goto:new_gemini_tab:{GeminiDriver.GEMINI_APP_URL}"),
            events.index("close:ai_studio_tab"),
        )
        self.assertTrue(old_ai_page.closed)
        self.assertEqual(len(ctx.pages), 1)
        self.assertEqual(ctx.pages[0].url, GeminiDriver.GEMINI_APP_URL)

    def test_gemini_driver_closes_working_tab_cleanly_on_exit(self):
        events = []

        class FakePage:
            def __init__(self, name: str, url: str, ctx):
                self.name = name
                self.url = url
                self.context = ctx
                self.closed = False

            def goto(self, url: str, **kwargs):
                self.url = url
                events.append(f"goto:{self.name}:{url}")

            def close(self):
                self.closed = True
                events.append(f"close:{self.name}")
                if self in self.context.pages:
                    self.context.pages.remove(self)

        class FakeContext:
            def __init__(self):
                self.pages = []

            def new_page(self):
                p = FakePage("blank_tab", "about:blank", self)
                self.pages.append(p)
                events.append("new_page:blank_tab")
                return p

        # Case 1: Multiple tabs open -> Gemini tab closes cleanly with zero zombie tabs
        ctx_multi = FakeContext()
        other_tab = FakePage("other_tab", "https://example.com", ctx_multi)
        gem_tab = FakePage("gemini_tab", "https://gemini.google.com/app", ctx_multi)
        ctx_multi.pages.extend([other_tab, gem_tab])

        drv1 = GeminiDriver()
        drv1.pw = mock.MagicMock()
        drv1.browser = mock.MagicMock(contexts=[ctx_multi])
        drv1.page = gem_tab
        drv1.kapat(sekmeyi_kapat=True)

        self.assertTrue(gem_tab.closed)
        self.assertEqual(len(ctx_multi.pages), 1)
        self.assertIs(ctx_multi.pages[0], other_tab)

        # Case 2: Sole tab open -> opens about:blank BEFORE closing Gemini tab so Chrome exits cleanly
        events.clear()
        ctx_single = FakeContext()
        sole_gem_tab = FakePage("sole_gemini_tab", "https://gemini.google.com/app", ctx_single)
        ctx_single.pages.append(sole_gem_tab)

        drv2 = GeminiDriver()
        drv2.pw = mock.MagicMock()
        drv2.browser = mock.MagicMock(contexts=[ctx_single])
        drv2.page = sole_gem_tab
        drv2.kapat(sekmeyi_kapat=True)

        self.assertTrue(sole_gem_tab.closed)
        self.assertLess(events.index("new_page:blank_tab"), events.index("close:sole_gemini_tab"))
        self.assertEqual(len(ctx_single.pages), 1)
        self.assertEqual(ctx_single.pages[0].url, "about:blank")

    def test_chrome_launch_flags_suppress_restore_pages_bubble(self):
        required_flags = (
            "--hide-crash-restore-bubble",
            "--disable-session-crashed-bubble",
            "--noerrdialogs",
        )
        # 1) config.py CHROME_LAUNCH_FLAGS
        for flag in required_flags:
            self.assertIn(flag, config.CHROME_LAUNCH_FLAGS)

        # 2) AIStudioBot/chrome_baslat.bat
        bat_text = (BOT_DIR / "chrome_baslat.bat").read_text(encoding="utf-8")
        for flag in required_flags:
            self.assertIn(flag, bat_text, f"{flag} missing in chrome_baslat.bat")

        # 3) belgeselci/server.ts Chrome CDP launcher
        server_ts = (BOT_DIR.parent / "belgeselci" / "server.ts").read_text(encoding="utf-8")
        for flag in required_flags:
            self.assertIn(flag, server_ts, f"{flag} missing in belgeselci/server.ts")

    def test_nano_banana_3_priority_and_three_tier_fallback_chain(self):
        # 1) Primary priority is Nano Banana 3 (gemini-nano-banana-3) -> safe fallback Nano Banana 2.1
        self.assertEqual(config.AI_STUDIO_PRIMARY_MODEL, "Nano Banana 3")
        self.assertEqual(config.AI_STUDIO_PRIMARY_MODEL_ID, "gemini-nano-banana-3")
        self.assertEqual(config.AI_STUDIO_FALLBACK_MODEL, "Nano Banana 2.1")
        self.assertEqual(AIStudioDriver.MODEL_ONCELIK_ZINCIRI[0]["label"], "Nano Banana 3")
        self.assertEqual(AIStudioDriver.MODEL_ONCELIK_ZINCIRI[1]["label"], "Nano Banana 2.1")

        # 2) Full 3-tier fallback in isolated temp project:
        #    Scene #85 succeeds on NB3, Scene #87 hits quota on NB3 -> switches to NB2.1 & succeeds,
        #    Scene #89 hits quota on NB2.1 -> switches to gemini.google.com/app & succeeds!
        class ThreeTierAiDriver(FakeImageDriver):
            def __init__(self, script: list):
                super().__init__("aistudio", script)
                self.aktif_model = "Nano Banana 3"
                self.aktif_model_id = "gemini-nano-banana-3"
                self.switched_models = []

            def yedek_modele_gec(self, neden: str = "kota_limiti") -> bool:
                if self.aktif_model == "Nano Banana 3":
                    self.aktif_model = "Nano Banana 2.1"
                    self.aktif_model_id = "gemini-nano-banana-2.1"
                    self.switched_models.append(self.aktif_model)
                    return True
                return False

        with tempfile.TemporaryDirectory() as tmp:
            project_dir = Path(tmp)
            helper = TestIsolatedTimelineFallbackWorkflow()
            timeline_path = helper._build_temp_project(
                project_dir,
                existing_count=1,
                missing_orders=[85, 87, 89],
            )
            ai_driver = ThreeTierAiDriver(
                script=[
                    ("BASARILI", "nb3 ok 85"),
                    ("KOTA_DOLDU", "Nano Banana 3 quota reached"),
                    ("BASARILI", "nb2.1 ok 87"),
                    ("KOTA_DOLDU", "Nano Banana 2.1 quota reached"),
                ]
            )
            gemini_driver = FakeImageDriver("gemini", script=[])

            def fake_factory(platform: str):
                if platform == "gemini":
                    return gemini_driver, "Gemini Web (Neon Medium)", "2K", "4K"
                return ai_driver, "AI Studio (Nano Banana 3)", "1K", "2K"

            buf = io.StringIO()
            with (
                mock.patch.object(bot, "_resim_surucusu_olustur", side_effect=fake_factory),
                mock.patch.object(bot, "turkceye_cevir", return_value="(mock tr)"),
                mock.patch.object(bot, "bip_cal"),
                mock.patch.object(bot.time, "sleep"),
                redirect_stdout(buf),
            ):
                summary = bot._timeline_v2_akisi(
                    timeline_yolu=timeline_path,
                    gorev="images",
                    image_platform="aistudio",
                    mode="auto",
                    etkilesimli=False,
                )

            out = buf.getvalue()
            self.assertEqual(ai_driver.switched_models, ["Nano Banana 2.1"])
            self.assertEqual(len(ai_driver.saved_paths), 2)
            self.assertEqual(len(gemini_driver.saved_paths), 1)
            self.assertEqual(summary["ready"], 4)
            self.assertEqual(summary["missing"], 0)
            self.assertTrue(summary["fallback_used"])
            self.assertIn("Nano Banana 3 limiti tespit edildi → Nano Banana 2.1 yedeğine geçiliyor", out)
            self.assertIn("Nano Banana 2.1 limiti tespit edildi → gemini.google.com yedeğine geçiliyor", out)


if __name__ == "__main__":
    unittest.main(verbosity=2)
