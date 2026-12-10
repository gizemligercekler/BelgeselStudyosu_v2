# Gerçek Sinematik SFX Kütüphanesi (`sfx-library/`)

Bu klasör, Belgesel Stüdyosu v2 için **gerçek `.mp3` / `.wav` / `.ogg` / `.m4a` ses efektlerini** düzenli 16 kategoride saklamanızı sağlar.

## Temel Prensip (Sıfır Yapay Ses)

- Sistem **asla** yapay/sentetik bip veya gürültü üretmez.
- Yalnızca ilgili alt klasöre koyduğunuz **gerçek ses dosyaları** kullanılır.
- Boş kalan kategoriler otomatik ve sessizce atlanır.
- Bir kategoriye birden fazla dosya eklerseniz eşleştirici sahneler arasında deterministik olarak çeşitlendirme yapar (aynı ses tekrar etmez).

## Nasıl Eklenir?

1. **Arayüzden (Önerilen):** `03 Dışa Aktar` → **🔊 Gerçek Sinematik SFX** → **📂 SFX Kütüphanesi (X/16 hazır)** penceresini açıp istediğiniz kategoriye tek tıkla `.mp3/.wav` yükleyebilir, dinleyebilir ve silebilirsiniz.
2. **Manuel Klasörden:** İndirdiğiniz gerçek SFX dosyalarını doğrudan ilgili klasörlere kopyalayın:
   - `sfx-library/ambience/` → 7 temel ortam katmanı (`fire`, `sea`, `river`, `storm`, `wind`, `temple`, `crowd`).
   - `sfx-library/` (kök) veya `sfx-library/sfx/` → 4 evrensel Micro-SFX (`impact` bölüm geçişi, `whoosh` infografik, `click` CTA, `reveal` kanca sonrası intro).
   - `sfx-library/events/` → Özel kültürel & doğa olay sesleri (örn. `vulture.mp3` / `akbaba.wav`, `ezan.mp3`, `church_bell.mp3`, `horse.mp3`, `sword.mp3`). Öncelik daima `events/` klasöründedir; geriye dönük uyumluluk için `vulture_hawk/`, `horses_caravan/`, `battle_clash/` gibi önceden hazırlanmış alt klasörler de yedek olarak taranır (olumsuz bağlam kalkanı + 45 sn bekleme + 0 sentetik ses korunur).

## 16 Standart Kategori

| # | Klasör (`id`) | Açıklama | Otomatik Tetikleyiciler |
|---|---|---|---|
| 1 | `vulture_hawk/` | Akbaba / Yırtıcı Kuş | `CinemaActors.drawBirdFlock`, akbaba/şahin/kartal |
| 2 | `birds_ambient/` | Doğa & Kuş Sesleri | Doğa, orman, vadi, cennet bahçesi |
| 3 | `fire_crackle/` | Ateş & Meşale Çıtırtısı | `CinemaActors.drawTorchFireAndEmbers`, ateş/meşale/köz |
| 4 | `wind_desert/` | Çöl / Ova Rüzgarı | `CinemaActors.drawAtmosphereLayer`, çöl/ova/toz/harabe |
| 5 | `footsteps_stone/` | Ayak / Yürüme Sesi | `guideEnabled: true` (profesör/rehber yürüyüşü), adım |
| 6 | `stone_chisel/` | Taş Yontma / Kazı / Dikilitaş | `CinemaActors.drawMonumentRise`, taş/kazı/dikilitaş |
| 7 | `crowd_ritual/` | Ayin / Kalabalık / Şölen | Ayin, ritüel, şölen, toplanma, kabile |
| 8 | `water_river/` | Nehir / Yağmur / Sarnıç / Su | `water_shimmer`, `sailing_ship`, Fırat/Dicle/yağmur/su |
| 9 | `horses_caravan/` | At / Kervan / Savaş Arabası | `drawWalkingCaravan`, `drawRunningAnimals`, kervan/at |
| 10 | `temple_ambience/` | İbadethane / Tapınak Yankısı | Tapınak, mabed, kutsal alan, mağara yankısı |
| 11 | `battle_clash/` | Savaş / Kılıç / Çatışma | Savaş, muharebe, kılıç, kuşatma |
| 12 | `city_traffic/` | Modern Şehir / Araba Geçişi | Modern şehir, araba, trafik, günümüz |
| 13 | `train_pass/` | Tren Geçişi | Tren, demiryolu, lokomotif, istasyon |
| 14 | `page_turn/` | Belge / Parşömen / Harita Açılışı | `highlighter_doc`, `route_map`, belge/parşömen |
| 15 | `whoosh_reveal/` | Yumuşak Odaklama / Geçiş | `annotated_photo`, `split_compare`, yakınlaştırma |
| 16 | `heartbeat_tension/` | Gizem / Kafatası / Gerilim | Gizem, kafatası, sır, gerilim, gömülü tapınak |

## Git Koruması

`.gitignore` kuralı sayesinde `sfx-library/` altındaki kullanıcı ses dosyaları (`.mp3`, `.wav`, `.ogg`, `.m4a`, `.flac`, `.aac`) Git deposuna eklenmez; yalnızca `catalog.json`, `README.md` ve kategori `.gitkeep` dosyaları takip edilir.
