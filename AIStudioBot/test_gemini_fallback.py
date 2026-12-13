import importlib.util
import io
import json
import sys
import tempfile
import types
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

# Ensure AIStudioBot modules resolve regardless of working directory
BOT_DIR = Path(__file__).resolve().parent
if str(BOT_DIR) not in sys.path:
    sys.path.insert(0, str(BOT_DIR))


def _ensure_optional_test_stubs() -> None:
    """Provide minimal stdlib stubs when rich/playwright are absent in headless CI."""
    if importlib.util.find_spec("rich") is None:
        rich_mod = types.ModuleType("rich")
        console_mod = types.ModuleType("rich.console")
        panel_mod = types.ModuleType("rich.panel")
        prompt_mod = types.ModuleType("rich.prompt")

        class _StubConsole:
            def print(self, *args, **kwargs):
                pass

        class _StubPanel:
            def __init__(self, renderable="", **kwargs):
                self.renderable = renderable

        class _StubPrompt:
            @staticmethod
            def ask(prompt="", default=""):
                return default

        console_mod.Console = _StubConsole
        panel_mod.Panel = _StubPanel
        prompt_mod.Prompt = _StubPrompt
        sys.modules.setdefault("rich", rich_mod)
        sys.modules.setdefault("rich.console", console_mod)
        sys.modules.setdefault("rich.panel", panel_mod)
        sys.modules.setdefault("rich.prompt", prompt_mod)

    if importlib.util.find_spec("playwright") is None:
        pw_mod = types.ModuleType("playwright")
        sync_mod = types.ModuleType("playwright.sync_api")

        class _StubType:
            pass

        def _stub_sync_playwright():
            raise RuntimeError("playwright is not installed in this headless test environment")

        sync_mod.Browser = _StubType
        sync_mod.Page = _StubType
        sync_mod.Playwright = _StubType
        sync_mod.sync_playwright = _stub_sync_playwright
        sys.modules.setdefault("playwright", pw_mod)
        sys.modules.setdefault("playwright.sync_api", sync_mod)


_ensure_optional_test_stubs()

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


class TestOmniVideoMode(unittest.TestCase):
    def test_omni_video_constants_and_system_instructions_guard(self):
        self.assertEqual(config.OMNI_VIDEO_MODEL_LABEL, "Gemini Omni 1.2 Flash")
        self.assertEqual(config.OMNI_VIDEO_MODEL_ID, "gemini-omni-1.2-flash")
        self.assertEqual(config.OMNI_VIDEO_ASPECT_RATIO, "16:9")
        self.assertEqual(config.OMNI_VIDEO_RESOLUTION, "1080p")
        self.assertEqual(config.OMNI_VIDEO_FALLBACK_RESOLUTION, "720p")
        self.assertEqual(config.OMNI_VIDEO_DURATION_SEC, 8)
        self.assertFalse(config.OMNI_VIDEO_SUPPORTS_SYSTEM_INSTRUCTIONS)

        # AIStudioDriver mirrors config constants
        self.assertEqual(AIStudioDriver.OMNI_VIDEO_MODEL_LABEL, "Gemini Omni 1.2 Flash")
        self.assertEqual(AIStudioDriver.OMNI_VIDEO_MODEL_ID, "gemini-omni-1.2-flash")
        self.assertEqual(AIStudioDriver.OMNI_VIDEO_ASPECT_RATIO, "16:9")
        self.assertEqual(AIStudioDriver.OMNI_VIDEO_RESOLUTION, "1080p")
        self.assertFalse(AIStudioDriver.OMNI_VIDEO_SUPPORTS_SYSTEM_INSTRUCTIONS)

        # Ensure video_sayfasini_hazirla never calls/searches System instructions
        drv = AIStudioDriver()
        drv.page = mock.MagicMock()
        drv.page.url = "https://aistudio.google.com/prompts/new_chat"
        drv.page.locator.return_value.count.return_value = 0
        drv._prompt_kutusu_hazir_mi = mock.MagicMock(return_value=True)
        drv.omni_video_modeli_sec = mock.MagicMock(return_value=True)
        drv._en_boy_orani_sec = mock.MagicMock(return_value=True)
        drv._video_cozunurluk_sec = mock.MagicMock(return_value="1080p")
        drv._video_suresi_ayarla = mock.MagicMock(return_value=8)
        drv._yeni_sohbet_butonu_bul = mock.MagicMock(return_value=None)

        with mock.patch("ai_studio_driver.time.sleep"):
            info = drv.video_sayfasini_hazirla(en_boy_orani="16:9", cozunurluk="1080p", sure_sn=8)

        self.assertEqual(info["model"], "Gemini Omni 1.2 Flash")
        self.assertEqual(info["aspect_ratio"], "16:9")
        self.assertEqual(info["resolution"], "1080p")
        self.assertEqual(info["duration_sec"], 8)
        self.assertFalse(info["system_instructions_touched"])
        drv.omni_video_modeli_sec.assert_called_once()
        drv._en_boy_orani_sec.assert_called_once_with("16:9")
        drv._video_cozunurluk_sec.assert_called_once_with(hedef="1080p", yedek="720p")
        drv._video_suresi_ayarla.assert_called_once_with(8)

    def test_cli_backward_compatible_image_default_and_video_flags(self):
        default_args = bot.argumanlari_coz([])
        self.assertEqual(default_args.mode, "image")
        self.assertIsNone(default_args.video_jobs)
        self.assertFalse(default_args.dry_run)
        self.assertEqual(default_args.duration, 8)

        video_args = bot.argumanlari_coz(
            ["--mode", "video", "--video-jobs", "video_jobs.json", "--duration", "10", "--dry-run"]
        )
        self.assertEqual(video_args.mode, "video")
        self.assertEqual(video_args.video_jobs, "video_jobs.json")
        self.assertEqual(video_args.duration, 10)
        self.assertTrue(video_args.dry_run)

    def test_video_mode_dry_run_validates_jobs_skip_existing_and_blocks_traversal(self):
        with tempfile.TemporaryDirectory() as tmp:
            project_dir = Path(tmp)
            images_dir = project_dir / "media" / "images"
            videos_dir = project_dir / "media" / "ai_video"
            images_dir.mkdir(parents=True, exist_ok=True)
            videos_dir.mkdir(parents=True, exist_ok=True)

            # Existing approved still for Image-to-Video
            still_path = images_dir / "001_opening.jpg"
            still_path.write_bytes(FAKE_JPEG_BYTES)

            # Pre-existing valid MP4 (>= OMNI_VIDEO_MIN_VALID_BYTES) -> must be skipped idempotently
            existing_mp4 = videos_dir / "002_already_done_omni.mp4"
            existing_mp4.write_bytes(b"\x00\x00\x00\x18ftypmp42" + (b"A" * 60_000))

            # Corrupt/tiny MP4 -> must NOT be skipped
            corrupt_mp4 = videos_dir / "003_corrupt_omni.mp4"
            corrupt_mp4.write_bytes(b"tiny")

            jobs_payload = [
                {
                    "sceneIndex": 1,
                    "title": "Cold Open Establishing",
                    "prompt": "Slow orbital push-in across mountain ruins at dawn, silent ambient motion, no speech, no dialogue, no music, no text overlay, no modern objects",
                    "imagePath": "media/images/001_opening.jpg",
                    "durationSec": 8,
                    "outputFilename": "001_opening_omni.mp4",
                },
                {
                    "sceneIndex": 2,
                    "title": "Already Done Scene",
                    "prompt": "Gentle drifting mist over valley, silent ambient motion, no speech, no dialogue, no music, no text overlay, no modern objects",
                    "durationSec": 10,
                    "outputFilename": "002_already_done_omni.mp4",
                },
                {
                    "sceneIndex": 3,
                    "title": "Text to Video Scene",
                    "prompt": "Slow aerial crane over ocean storm horizon, silent ambient motion, no speech, no dialogue, no music, no text overlay, no modern objects",
                    "durationSec": 25,  # Should clamp to 15
                    "outputFilename": "003_corrupt_omni.mp4",
                },
            ]
            jobs_file = project_dir / "video_jobs.json"
            jobs_file.write_text(json.dumps(jobs_payload, indent=2), encoding="utf-8")

            # Dry-run MUST NOT instantiate AIStudioDriver or touch Playwright
            buf = io.StringIO()
            with (
                mock.patch.object(bot, "AIStudioDriver", side_effect=AssertionError("Driver must not run in dry-run!")),
                redirect_stdout(buf),
            ):
                summary = bot.omni_video_akisi(
                    video_jobs_yolu=jobs_file,
                    dry_run=True,
                    skip_existing=True,
                )

            self.assertEqual(summary["mode"], "video")
            self.assertTrue(summary["dry_run"])
            self.assertEqual(summary["model"], "Gemini Omni 1.2 Flash")
            self.assertEqual(summary["model_id"], "gemini-omni-1.2-flash")
            self.assertEqual(summary["aspect_ratio"], "16:9")
            self.assertEqual(summary["resolution"], "1080p")
            self.assertFalse(summary["supports_system_instructions"])
            self.assertEqual(summary["total_jobs"], 3)
            self.assertEqual(summary["pending_jobs"], 2)
            self.assertEqual(summary["skipped_existing"], ["002_already_done_omni.mp4"])
            self.assertEqual(summary["jobs"][0]["generationType"], "image_to_video")
            self.assertEqual(summary["jobs"][2]["generationType"], "text_to_video")
            self.assertEqual(summary["jobs"][2]["durationSec"], 15)
            self.assertFalse(summary["jobs"][2]["skip"])

            # Path traversal in imagePath MUST be rejected
            bad_jobs_file = project_dir / "bad_video_jobs.json"
            bad_jobs_file.write_text(
                json.dumps(
                    [
                        {
                            "sceneIndex": 1,
                            "title": "Traversal Test",
                            "prompt": "Test prompt",
                            "imagePath": "../../outside_secret.jpg",
                            "durationSec": 8,
                            "outputFilename": "001_bad.mp4",
                        }
                    ]
                ),
                encoding="utf-8",
            )
            with self.assertRaises(ValueError):
                bot.video_islerini_yukle_ve_dogrula(bad_jobs_file, base_dir=project_dir)

    def test_omni_video_workflow_runs_image_to_video_and_updates_timeline(self):
        class FakeOmniDriver:
            def __init__(self):
                self.connected_mode = None
                self.prepared_calls = []
                self.prompt_calls = []
                self.closed = False

            def baglan(self, hedef_mod: str = "image"):
                self.connected_mode = hedef_mod

            def video_sayfasini_hazirla(self, en_boy_orani="16:9", cozunurluk="1080p", sure_sn=8, **kwargs):
                self.prepared_calls.append((en_boy_orani, cozunurluk, sure_sn))
                return {"system_instructions_touched": False}

            def video_prompt_gonder_ve_bekle(self, prompt, gorsel_yolu=None, zaman_asimi_sn=240):
                self.prompt_calls.append((prompt, gorsel_yolu))
                return "BASARILI", "Omni ok"

            def son_videoyu_kaydet(self, hedef_mp4_yolu: Path):
                hedef_mp4_yolu.parent.mkdir(parents=True, exist_ok=True)
                hedef_mp4_yolu.write_bytes(b"\x00\x00\x00\x18ftypmp42" + (b"V" * 60_000))
                return hedef_mp4_yolu, "mock_omni_blob"

            def kapat(self, **kwargs):
                self.closed = True

        with tempfile.TemporaryDirectory() as tmp:
            project_dir = Path(tmp)
            images_dir = project_dir / "media" / "images"
            images_dir.mkdir(parents=True, exist_ok=True)
            still = images_dir / "001_hero.jpg"
            still.write_bytes(FAKE_JPEG_BYTES)

            timeline_path = project_dir / "timeline.json"
            timeline_path.write_text(
                json.dumps(
                    {
                        "scenes": [
                            {
                                "id": "scene_1",
                                "orderNumber": 1,
                                "title": "Hero Opening",
                                "mediaType": "ai_image",
                                "filename": "media/images/001_hero.jpg",
                                "status": "ready",
                            }
                        ]
                    },
                    indent=2,
                ),
                encoding="utf-8",
            )

            jobs_file = project_dir / "video_jobs.json"
            jobs_file.write_text(
                json.dumps(
                    [
                        {
                            "sceneIndex": 1,
                            "sceneId": "scene_1",
                            "title": "Hero Opening",
                            "prompt": "Slow push-in across ancient hall, silent ambient motion, no speech, no dialogue, no music, no text overlay, no modern objects",
                            "imagePath": "media/images/001_hero.jpg",
                            "durationSec": 8,
                            "outputFilename": "001_Hero_Opening_omni.mp4",
                        }
                    ]
                ),
                encoding="utf-8",
            )

            fake_drv = FakeOmniDriver()
            buf = io.StringIO()
            with mock.patch.object(bot.time, "sleep"), redirect_stdout(buf):
                summary = bot.omni_video_akisi(
                    video_jobs_yolu=jobs_file,
                    timeline_yolu=timeline_path,
                    dry_run=False,
                    skip_existing=True,
                    driver=fake_drv,
                )

            self.assertEqual(fake_drv.connected_mode, "video")
            self.assertEqual(fake_drv.prepared_calls, [("16:9", "1080p", 8)])
            self.assertEqual(len(fake_drv.prompt_calls), 1)
            self.assertEqual(fake_drv.prompt_calls[0][1], still.resolve())
            self.assertTrue(fake_drv.closed)
            self.assertEqual(summary["generated_videos"], 1)
            self.assertEqual(summary["failed_jobs"], [])

            out_mp4 = project_dir / "media" / "ai_video" / "001_Hero_Opening_omni.mp4"
            self.assertTrue(out_mp4.is_file())

            tl_updated = json.loads(timeline_path.read_text(encoding="utf-8"))
            self.assertEqual(tl_updated["scenes"][0]["mediaType"], "ai_video")
            self.assertEqual(tl_updated["scenes"][0]["filename"], "media/ai_video/001_Hero_Opening_omni.mp4")


class TestOmniRealDomV485(unittest.TestCase):
    """v4.8.5: Gerçek AI Studio DOM yapısına (Video sekmesi, aria-label, Run aktif bekleme) mock'lu birim testleri."""

    def test_model_sec_clicks_video_category_and_selects_omni_option(self):
        events = []
        state = {"active_model": "Nano Banana 3 (gemini-nano-banana-3)", "category": "Images"}

        class FakeLocator:
            def __init__(self, key: str, items=None):
                self.key = key
                self._items = items if items is not None else [self]

            @property
            def first(self):
                return self._items[0] if self._items else FakeLocator(f"{self.key}:empty", [])

            def count(self):
                return len(self._items)

            def nth(self, idx):
                return self._items[idx]

            def is_visible(self, timeout=None):
                if self.key == "omni_option":
                    return state["category"] in ("Video", "All")
                return len(self._items) > 0

            def inner_text(self, timeout=None):
                if self.key == "selector_card":
                    return state["active_model"]
                if self.key == "video_tab":
                    return "Video"
                if self.key == "omni_option":
                    return "Gemini Omni 1.2 Flash\ngemini-omni-1.2-flash"
                return ""

            def click(self, timeout=None, force=False):
                events.append(("click", self.key))
                if self.key == "video_tab":
                    state["category"] = "Video"
                elif self.key == "omni_option":
                    state["active_model"] = "Gemini Omni 1.2 Flash (gemini-omni-1.2-flash)"

            def filter(self, has_text=None):
                txt = getattr(has_text, "pattern", str(has_text or ""))
                if self.key == "categories" and "Video" in txt:
                    return FakeLocator("video_tab")
                if self.key == "options" and ("Omni" in txt or "omni" in txt):
                    if state["category"] in ("Video", "All"):
                        return FakeLocator("omni_option")
                    return FakeLocator("omni_option_hidden", [])
                return FakeLocator("empty", [])

            def locator(self, css: str):
                if ".model-options-container" in self.key or self.key == "options":
                    return FakeLocator("options")
                return FakeLocator("empty", [])

        class FakePage:
            def locator(self, sel: str):
                if sel == ".model-selector-card":
                    return FakeLocator("selector_card")
                if sel.startswith(".model-categories-container"):
                    return FakeLocator("categories")
                if sel.startswith(".model-options-container"):
                    return FakeLocator("options")
                return FakeLocator("empty", [])

            def get_by_role(self, role, name=None):
                return FakeLocator("empty", [])

            def get_by_text(self, text):
                return FakeLocator("empty", [])

        drv = AIStudioDriver()
        drv.page = FakePage()
        with mock.patch("ai_studio_driver.time.sleep"):
            ok = drv.omni_video_modeli_sec()

        self.assertTrue(ok)
        self.assertIn(("click", "selector_card"), events)
        self.assertIn(("click", "video_tab"), events)
        self.assertIn(("click", "omni_option"), events)
        self.assertLess(events.index(("click", "video_tab")), events.index(("click", "omni_option")))

    def test_video_sayfasini_hazirla_raises_when_omni_model_not_verified(self):
        drv = AIStudioDriver()
        drv.page = mock.MagicMock()
        drv.yeni_sohbet_ac = mock.MagicMock()
        drv._playground_temizle = mock.MagicMock()
        drv.omni_video_modeli_sec = mock.MagicMock(return_value=False)

        with self.assertRaises(RuntimeError) as ctx:
            drv.video_sayfasini_hazirla()

        self.assertIn("Gemini Omni 1.2 Flash", str(ctx.exception))
        self.assertIn("Video sekmesi", str(ctx.exception))

    def test_aria_label_controls_prioritized_for_aspect_resolution_and_duration(self):
        clicked_selectors = []
        filled_values = []

        class FakeControl:
            def __init__(self, sel: str, text_val: str = ""):
                self.sel = sel
                self.text_val = text_val

            @property
            def first(self):
                return self

            @property
            def last(self):
                return self

            def count(self):
                return 1

            def is_visible(self, timeout=None):
                return True

            def wait_for(self, state=None, timeout=None):
                return None

            def inner_text(self, timeout=None):
                return self.text_val

            def click(self, timeout=None, force=False):
                clicked_selectors.append(self.sel)

            def fill(self, value: str, timeout=None):
                filled_values.append((self.sel, value))

            def press(self, key: str, timeout=None):
                clicked_selectors.append(f"press:{key}")

            def filter(self, has_text=None):
                pat = getattr(has_text, "pattern", str(has_text or ""))
                return FakeControl(f"{self.sel}[{pat}]", pat)

        class FakePage:
            def locator(self, sel: str):
                if sel == 'mat-select[aria-label="Aspect ratio"]':
                    return FakeControl(sel, "Auto")
                if sel == 'mat-select[aria-label="Video Resolution"]':
                    return FakeControl(sel, "360p")
                if sel == 'input[aria-label="Video duration in seconds"]:not([type="range"])':
                    return FakeControl(sel, "")
                if sel == "mat-option":
                    return FakeControl(sel, "")
                return mock.MagicMock(count=lambda: 0)

            def get_by_role(self, role, name=None):
                pat = getattr(name, "pattern", str(name or ""))
                return FakeControl(f"role:{role}:{pat}", pat)

        drv = AIStudioDriver()
        drv.page = FakePage()
        with mock.patch("ai_studio_driver.time.sleep"):
            drv._en_boy_orani_sec("16:9")
            res_val = drv._video_cozunurluk_sec("1080p")
            dur_val = drv._video_suresi_ayarla(8)

        self.assertEqual(res_val, "1080p")
        self.assertEqual(dur_val, 8)
        self.assertIn('mat-select[aria-label="Aspect ratio"]', clicked_selectors)
        self.assertTrue(any("16:9" in s for s in clicked_selectors))
        self.assertIn('mat-select[aria-label="Video Resolution"]', clicked_selectors)
        self.assertIn(
            ('input[aria-label="Video duration in seconds"]:not([type="range"])', "8"),
            filled_values,
        )

    def test_video_prompt_waits_for_disabled_run_button_then_clicks_and_succeeds(self):
        run_checks = {"calls": 0, "clicked": False}

        class FakeRunButton:
            @property
            def first(self):
                return self

            @property
            def last(self):
                return self

            def count(self):
                return 1

            def is_visible(self, timeout=None):
                return True

            def is_enabled(self, timeout=None):
                run_checks["calls"] += 1
                # First 2 polls disabled while reference image uploads, 3rd poll enabled
                return run_checks["calls"] >= 3

            def click(self, timeout=None, force=False):
                run_checks["clicked"] = True

        class FakePromptBox:
            def click(self, timeout=None):
                return None

            def fill(self, text: str, timeout=None):
                return None

        drv = AIStudioDriver()
        drv.page = mock.MagicMock()
        drv.page.evaluate = mock.MagicMock(
            return_value={"src": "blob:https://aistudio.google.com/abc", "width": 1920, "height": 1080, "duration": 8.0}
        )
        drv._mevcut_video_srclerini_al = mock.MagicMock(return_value=set())
        drv._prompt_kutusunu_bul = mock.MagicMock(return_value=FakePromptBox())
        drv._referans_gorsel_yukle = mock.MagicMock(return_value=True)
        drv._run_butonunu_bul = mock.MagicMock(return_value=FakeRunButton())
        drv._video_uretim_basladi_mi = mock.MagicMock(side_effect=[True, False])
        drv.kota_hatasi_kontrol = mock.MagicMock(return_value=None)

        with tempfile.TemporaryDirectory() as tmp:
            ref_img = Path(tmp) / "ref.jpg"
            ref_img.write_bytes(FAKE_JPEG_BYTES)
            with mock.patch("ai_studio_driver.time.sleep"):
                status, msg = drv.video_prompt_gonder_ve_bekle(
                    "Slow cinematic push-in",
                    gorsel_yolu=ref_img,
                    zaman_asimi_sn=30,
                    run_hazir_bekleme_sn=15.0,
                )

        self.assertEqual(status, "BASARILI")
        self.assertIn("1920x1080", msg)
        self.assertGreaterEqual(run_checks["calls"], 3)
        self.assertTrue(run_checks["clicked"])
        drv.page.keyboard.press.assert_not_called()

    def test_video_prompt_catches_quota_while_waiting_for_run_button(self):
        class AlwaysDisabledRun:
            @property
            def first(self):
                return self

            @property
            def last(self):
                return self

            def count(self):
                return 1

            def is_visible(self, timeout=None):
                return True

            def is_enabled(self, timeout=None):
                return False

        drv = AIStudioDriver()
        drv.page = mock.MagicMock()
        drv._mevcut_video_srclerini_al = mock.MagicMock(return_value=set())
        drv._prompt_kutusunu_bul = mock.MagicMock(return_value=mock.MagicMock())
        drv._run_butonunu_bul = mock.MagicMock(return_value=AlwaysDisabledRun())
        drv.kota_hatasi_kontrol = mock.MagicMock(return_value="Quota exceeded")

        with mock.patch("ai_studio_driver.time.sleep"):
            status, msg = drv.video_prompt_gonder_ve_bekle(
                "Slow push-in",
                gorsel_yolu=None,
                zaman_asimi_sn=30,
                run_hazir_bekleme_sn=5.0,
            )

        self.assertEqual(status, "KOTA_DOLDU")
        self.assertIn("Quota", msg)


class TestOmniMinorSafetyV486(unittest.TestCase):
    """v4.8.6: AI Studio Omni referans/cocuk guvenlik engeli algilama ve aninda I2V->T2V kurtarma testleri."""

    def test_referans_engeli_kontrol_detects_photorealistic_children_and_input_blocked(self):
        drv = AIStudioDriver()
        drv.page = mock.MagicMock()

        # 1) Exact real AI Studio photorealistic children block message
        drv.page.evaluate = mock.MagicMock(
            return_value=[
                "Input blocked: Sorry, we can't create videos from inputs containing photorealistic children. Please remove the reference and try again."
            ]
        )
        detected = drv.referans_engeli_kontrol()
        self.assertIsNotNone(detected)
        self.assertIn("photorealistic children", detected.lower())

        # 2) Generic safety policy / violates message
        drv.page.evaluate = mock.MagicMock(
            return_value=["Request failed: This media violates our safety policy."]
        )
        detected2 = drv.referans_engeli_kontrol()
        self.assertIsNotNone(detected2)
        self.assertIn("safety policy", detected2.lower())

        # 3) Clean DOM or non-list return -> None
        drv.page.evaluate = mock.MagicMock(return_value=["Model ready", "16:9 1080p"])
        self.assertIsNone(drv.referans_engeli_kontrol())
        drv.page.evaluate = mock.MagicMock(return_value={"src": "blob:video"})
        self.assertIsNone(drv.referans_engeli_kontrol())

    def test_video_prompt_returns_referans_engellendi_immediately_without_waiting_240s(self):
        class EnabledRunButton:
            @property
            def first(self):
                return self

            @property
            def last(self):
                return self

            def count(self):
                return 1

            def is_visible(self, timeout=None):
                return True

            def is_enabled(self, timeout=None):
                return True

            def click(self, timeout=None, force=False):
                return None

        drv = AIStudioDriver()
        drv.page = mock.MagicMock()
        drv._mevcut_video_srclerini_al = mock.MagicMock(return_value=set())
        drv._prompt_kutusunu_bul = mock.MagicMock(return_value=mock.MagicMock())
        drv._referans_gorsel_yukle = mock.MagicMock(return_value=True)
        drv._run_butonunu_bul = mock.MagicMock(return_value=EnabledRunButton())
        drv.kota_hatasi_kontrol = mock.MagicMock(return_value=None)
        drv._video_uretim_basladi_mi = mock.MagicMock(return_value=False)

        # No error during Run click, then immediate Input blocked on 1st wait poll
        drv.referans_engeli_kontrol = mock.MagicMock(
            side_effect=[
                None,
                "Input blocked: Sorry, we can't create videos from inputs containing photorealistic children. Please remove the reference and try again.",
            ]
        )

        with tempfile.TemporaryDirectory() as tmp:
            ref_img = Path(tmp) / "001_child_ref.jpg"
            ref_img.write_bytes(FAKE_JPEG_BYTES)
            with mock.patch("ai_studio_driver.time.sleep") as sleep_mock:
                status, msg = drv.video_prompt_gonder_ve_bekle(
                    "Slow cinematic push-in across ancient courtyard",
                    gorsel_yolu=ref_img,
                    zaman_asimi_sn=240,
                )

        self.assertEqual(status, "REFERANS_ENGELLENDI")
        self.assertIn("photorealistic children", msg.lower())
        # Must exit immediately on first poll (<= 3 sleep calls, never looping 240s)
        self.assertLessEqual(sleep_mock.call_count, 3)

    def test_omni_t2v_guvenli_prompt_strips_minor_and_person_terms(self):
        cleaned = bot._omni_t2v_guvenli_prompt(
            "Slow dolly toward a photorealistic young boy and little girl with people in temple courtyard"
        )
        lowered = cleaned.lower()
        for forbidden in ("boy", "girl", "child", "people"):
            self.assertNotIn(forbidden, lowered)
        self.assertIn("no speech", lowered)
        self.assertIn("no music", lowered)

    def test_omni_video_akisi_recovers_i2v_reference_block_immediately_with_single_t2v_retry(self):
        class FakeRecoveryDriver:
            def __init__(self):
                self.prompt_calls = []
                self.refresh_count = 0
                self.closed = False

            def baglan(self, hedef_mod: str = "image"):
                return None

            def video_sayfasini_hazirla(self, **kwargs):
                return {"system_instructions_touched": False}

            def sayfayi_zorla_yenile(self):
                self.refresh_count += 1

            def video_prompt_gonder_ve_bekle(self, prompt, gorsel_yolu=None, zaman_asimi_sn=240):
                self.prompt_calls.append((prompt, gorsel_yolu))
                if len(self.prompt_calls) == 1:
                    # 1st attempt (I2V with reference image) is blocked by child safety policy
                    return (
                        "REFERANS_ENGELLENDI",
                        "Input blocked: Sorry, we can't create videos from inputs containing photorealistic children. Please remove the reference and try again.",
                    )
                # 2nd attempt MUST be reference-free T2V (gorsel_yolu is None)
                return "BASARILI", "Video olustu (1920x1080, 8.0s)"

            def son_videoyu_kaydet(self, hedef_mp4_yolu: Path):
                hedef_mp4_yolu.parent.mkdir(parents=True, exist_ok=True)
                hedef_mp4_yolu.write_bytes(b"\x00\x00\x00\x18ftypmp42" + (b"R" * 60_000))
                return hedef_mp4_yolu, "mock_t2v_recovery"

            def kapat(self, **kwargs):
                self.closed = True

        with tempfile.TemporaryDirectory() as tmp:
            project_dir = Path(tmp)
            images_dir = project_dir / "media" / "images"
            images_dir.mkdir(parents=True, exist_ok=True)
            ref_img = images_dir / "012_temple_child.jpg"
            ref_img.write_bytes(FAKE_JPEG_BYTES)

            timeline_path = project_dir / "timeline.json"
            timeline_path.write_text(
                json.dumps(
                    {
                        "scenes": [
                            {
                                "id": "scene_12",
                                "orderNumber": 12,
                                "title": "Tapinak Sunagi",
                                "mediaType": "ai_image",
                                "filename": "media/images/012_temple_child.jpg",
                                "status": "ready",
                            }
                        ]
                    },
                    indent=2,
                ),
                encoding="utf-8",
            )

            jobs_file = project_dir / "video_jobs.json"
            jobs_file.write_text(
                json.dumps(
                    [
                        {
                            "sceneIndex": 12,
                            "sceneId": "scene_12",
                            "title": "Tapinak Sunagi",
                            "prompt": "Slow orbital push-in toward a young boy near ancient stone sanctuary at dusk, silent ambient motion, no speech, no dialogue, no music, no text overlay, no modern objects",
                            "imagePath": "media/images/012_temple_child.jpg",
                            "durationSec": 8,
                            "outputFilename": "012_Tapinak_Sunagi_omni.mp4",
                        }
                    ]
                ),
                encoding="utf-8",
            )

            fake_drv = FakeRecoveryDriver()
            buf = io.StringIO()
            with mock.patch.object(bot.time, "sleep"), redirect_stdout(buf):
                summary = bot.omni_video_akisi(
                    video_jobs_yolu=jobs_file,
                    timeline_yolu=timeline_path,
                    dry_run=False,
                    skip_existing=True,
                    driver=fake_drv,
                )

            # Exactly 2 calls: 1st I2V (with still), 2nd T2V (gorsel_yolu=None, sanitized prompt)
            self.assertEqual(len(fake_drv.prompt_calls), 2)
            self.assertEqual(fake_drv.prompt_calls[0][1], ref_img.resolve())
            self.assertIsNone(fake_drv.prompt_calls[1][1])
            self.assertNotIn("boy", fake_drv.prompt_calls[1][0].lower())
            self.assertTrue(fake_drv.closed)
            self.assertEqual(summary["generated_videos"], 1)
            self.assertEqual(summary["failed_jobs"], [])
            self.assertEqual(summary["t2v_recovered_jobs"], ["012_Tapinak_Sunagi_omni.mp4"])

            out_mp4 = project_dir / "media" / "ai_video" / "012_Tapinak_Sunagi_omni.mp4"
            self.assertTrue(out_mp4.is_file())

            tl_updated = json.loads(timeline_path.read_text(encoding="utf-8"))
            self.assertEqual(tl_updated["scenes"][0]["mediaType"], "ai_video")
            self.assertEqual(tl_updated["scenes"][0]["filename"], "media/ai_video/012_Tapinak_Sunagi_omni.mp4")


if __name__ == "__main__":
    unittest.main(verbosity=2)



