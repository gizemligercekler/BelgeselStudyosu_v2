"""v4.0-D: `--force` re-render of a valid custom_html scene must render the scene's REAL html
(never silently fall back to living_photo). Runs fully in a temp dir.
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import render_motion  # noqa: E402

RICH_HTML = """<!doctype html><html lang="tr"><head><meta charset="utf-8"><style>
html,body{margin:0;width:1920px;height:1080px;background:linear-gradient(135deg,#0b1220,#1e3a5f);color:#fff;font-family:Arial}
.card{position:absolute;left:160px;top:200px;width:760px;height:300px;background:#f5c542;color:#111;border-radius:24px;padding:40px;font-size:64px;font-weight:800}
.card2{position:absolute;left:1000px;top:420px;width:700px;height:300px;background:#ef476f;border-radius:24px;padding:40px;font-size:56px}
svg{position:absolute;left:200px;top:640px}
</style></head><body>
<div class="card" id="t1">SESİN ALALIR</div>
<div class="card2">Göbeklitepe · M.Ö. 9600</div>
<svg width="900" height="300"><circle cx="150" cy="150" r="110" fill="#06d6a0"/><rect x="330" y="40" width="480" height="220" fill="#118ab2"/></svg>
<script>window.setTime=function(t,d){document.getElementById('t1').style.transform='translateX('+(t*10)+'px)';};</script>
</body></html>"""


class TestCustomHtmlForceV40D(unittest.TestCase):
    def test_discover_custom_html_on_disk(self) -> None:
        with tempfile.TemporaryDirectory(prefix="v40d_disc_") as td:
            proj = Path(td)
            (proj / "media" / "motion").mkdir(parents=True)
            f = proj / "media" / "motion" / "custom_s_7.html"
            f.write_text(RICH_HTML, encoding="utf-8")
            self.assertEqual(render_motion.discover_custom_html_on_disk(proj, {"id": "s_7"}, 3), f.resolve())
            self.assertIsNone(render_motion.discover_custom_html_on_disk(proj, {"id": "zzz"}, 99))

    def test_force_rerender_keeps_real_custom_html(self) -> None:
        with tempfile.TemporaryDirectory(prefix="v40d_force_") as td:
            proj = Path(td)
            motion = proj / "media" / "motion"
            motion.mkdir(parents=True)
            (motion / "custom_s_7.html").write_text(RICH_HTML, encoding="utf-8")
            (motion / "custom_s_9.html").write_text(RICH_HTML, encoding="utf-8")
            timeline = {
                "scenes": [
                    {   # no customHtmlPath at all (what force:true saw in the field)
                        "id": "s_7", "orderNumber": 1, "mediaType": "motion_graphic", "durationSec": 1.0,
                        "title": "Sesin Alalır",
                        "motionSpec": {"template": "custom_html", "data": {"imagePath": "missing.jpg"}},
                    },
                    {   # stale/broken customHtmlPath but file exists on disk
                        "id": "s_9", "orderNumber": 2, "mediaType": "motion_graphic", "durationSec": 1.0,
                        "title": "Kartlar",
                        "motionSpec": {"template": "custom_html", "customHtmlPath": "media/motion/old_gone.html", "data": {}},
                    },
                ]
            }
            tl = proj / "timeline.json"
            tl.write_text(json.dumps(timeline, ensure_ascii=False), encoding="utf-8")
            proc = subprocess.run(
                [sys.executable, str(HERE / "render_motion.py"), "--timeline", str(tl), "--force"],
                capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600,
            )
            out = (proc.stdout or "") + (proc.stderr or "")
            print("\n[TEST-FORCE-CUSTOM-HTML]\n" + "\n".join(out.splitlines()[-14:]), flush=True)
            self.assertEqual(proc.returncode, 0, out[-1500:])
            self.assertNotIn("living_photo", out.lower().replace("living_photo.html", "").split("yedek")[-1] if "yedek" in out else "")
            self.assertNotIn("güvenli yedek", out)
            self.assertNotIn("Otomatik olarak güçlü yedek", out)
            data = json.loads(tl.read_text(encoding="utf-8"))
            for sc in data["scenes"]:
                rp = str((sc.get("motionSpec") or {}).get("renderedPath") or "")
                self.assertTrue(rp, f"no renderedPath for {sc['id']}")
                self.assertNotIn("living_photo", rp)
                self.assertTrue((proj / rp).is_file() and (proj / rp).stat().st_size > 2000, rp)
                self.assertEqual(sc["motionSpec"].get("template"), "custom_html")


if __name__ == "__main__":
    unittest.main(verbosity=2)
