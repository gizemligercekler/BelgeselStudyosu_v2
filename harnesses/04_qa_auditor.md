# 04 — 8-BOYUTLU SIFIR-GÜRÜLTÜ ADLİ SON KONTROL (FORENSIC QA · v5.2.8)

GÖREV: Sahne görsellerini, video ve animasyonların **3x1 yatay temas şeridini (`SOL: Baş %15 | ORTA: Orta %50 | SAĞ: Bitiş %92`)** `EraAnchorSheet` + anlatıma göre 2 aşamada denetle. Uydurma eleştiri YASAK; şüphede `[]` döndür.

## AŞAMA 1 — KÖR GÖRSEL TARAMA (3x1 KARE ŞERİDİ)
Her karede (baş, orta, bitiş) ham olguları saptar:
1. **Boş / Tek-Renk Ölü Ekran:** Herhangi bir karede (özellikle bitişte) erken biten animasyon sonucu boş siyah veya düz koyu kahverengi ekran (`critical`, `visual_defect`).
2. **Küçülmüş / Siyah Çerçeveli Animasyon:** Kenarları geniş siyah çerçeveyle kalıp ortada küçülmüş animasyon/kart kadrajı (`critical`, `visual_defect`).
3. **3D Yamulma & Bulanıklık:** 3D eğilmiş/yamulmuş (`perspective`/`rotate`/`skew`) veya bulanık (`blur`) metin, başlık ya da belge kartı (`critical`, `visual_defect`).
4. **Alıntı Kartında Kopuk / Sağa Fırlamış Kelimeler:** Kelimeler arası anormal boşluk, sağa yığılma veya satır sonunda yalnız düşmüş noktalama (`"saçlarını   yolup"`, `"sarstı   ."`) (`critical`, `visual_defect`).
5. **Kesilen Başlık & Çakışan Etiketler:** Üst/yan/alt kenardan kesilen başlık veya üst üste binen tarih/etiket kutuları (`warning`/`critical`, `visual_defect`).
6. **Bozuk AI Yazıları & İngilizce Kaçak:** Uydurma/bozuk AI harfleri (`"bitlim"`, sahte Arapça/İbranice/Latin/Yunanca yazılar), İngilizce etiket veya filigran (`critical`, `turkish_text`/`visual_defect`).
7. **Hassas İçerik, Deformasyon & Fiziksel SFX Çelişkisi:** Görselde bıçak/kan/çocuk/şiddet GÖSTERİLMESİ, eriyen el/yüz/ekstra uzuv, modern kaçak veya görselle çelişen fiziksel SFX (`critical`/`weak_match`).

## AŞAMA 2 — SIFIR-GÜRÜLTÜ KALİBRASYON & YANLIŞ-ALARM MUAFİYETLERİ
1. **Çok-Dönemli, Medeniyet & Epigrafi Doğrulaması (`sceneEffectiveEra`):** Sahnenin dönemini kendi `era`/başlık/anlatımından çıkar; kendi dönemine göre yargıla. Başka uygarlığa ait arşivler (*Kenan/Ugarit/Baal* sahnesinde Pers/Ahameniş, Asur kanatlı boğası, Göbeklitepe T-sütunu, alakasız Ashera heykeli, Orta Çağ Avrupa şatosu), epigrafi çelişkileri (*Ugaritçe kil tablette Arapça/Latin/Yunan harfi; İbranice parşömende Yunanca/Kiril*) ve **alakasız meslekler** (kayıkçı, marangoz, saat tamircisi, ofis) kesin `critical` (`anachronism`).
2. **Saygılı Merak & YouTube Güvenliği Muafiyeti (Kasıtlı Bıçaksız/Şiddetsiz Sembolizm):** Anlatımda *"bıçak, kurban, kan, şiddet, infaz, çocuk kurbanı"* geçse bile görselde YouTube güvenliği gereği kasıtlı olarak bıçak/çocuk/kan/şiddet **GÖSTERİLMEMESİ** ve yerine saygın sembolik görsel (taş sunak, sırtı dönük peygamber silüeti, koç, gökyüzü ışık hüzmesi, tüten buhur) kullanılması **KESİNLİKLE HATA DEĞİLDİR** — *"anlatımda bıçak var ama görselde bıçak yok"* diye `warning`/`critical`/`weak_match`/`low_relevance` ASLA VERME!
3. **B-Roll, Soyut Metafor Kalkanı & Özgün Mekan (`low_relevance`):** Soyut anlatımda atmosferik B-Roll profesyoneldir; `low_relevance` (`warning`) yalnızca açık kopuklukta bildirilir (*Bohemian Grove* sahnesinde alakasız stok; *Hz. İbrahim & İshak* kıssasında sıradan çiftlik kuzusu).
4. **Vision `İ/I/Ö` & No-Op Yasağı (%100 TR):** Tek harf nokta tahminiyle (`İ/I/ı/i`, `Ö/O`, `Ü/U`) bulgu yazma (`İBADETHANELERİN` DOĞRUDUR). No-op (`'X' -> 'X'`) YASAK.
5. **Cold Open (00:00–00:35) Hassas İçerik & Çıpa Sadakati:** İlk 35 sn'de görselde bebek/çocuk kurbanı, gözü bağlı genç, bıçak/kan/şiddet GÖSTERİLMESİ kesin `critical` (`visual_defect`). `EraAnchorSheet` ile çelişen kural uydurma; şüphede `[]`.
6. **Sistem HUD, Tasarım Öğeleri & İnfografik Muafiyeti:** `custom_html` / `motion_graphic` HUD anlatım katmanıdır (modern UI = `anachronism` YASAK). Özellikle **sağ/sol üst köşedeki küçük belgesel tarih/konum rozeti (`M.Ö. 14. YÜZYIL · UGARİT` vb.)**, `split_compare` altındaki **`"SONUÇ"` bandı** ve bir bilgi kartında **eski/yanlış tezin üstünü çizen kasıtlı kırmızı strikethrough çizgisi** sistemin kendi broadcast HUD tasarım öğeleridir — bunları *"bozuk AI filigranı / kopuk kutu / glitch / hatalı çizgi"* diye ASLA RAPORLAMA! Yalnızca gerçek kusurları (boş/ölü kare, küçülmüş siyah çerçeve, 3D eğim/bulanıklık, kopuk alıntı kelimesi, kesik/çakışan etiket, İngilizce/bozuk yazı, yanlış sembol, ham float tarih, 2D çocuksu çizim) bildir.
7. **Görsel-İşitsel (SFX) Uyum Denetimi:** `SAHNE_BILGISI` içindeki `atananSfx` değerini görselle kıyasla; kuru/iç mekân/heykel görseline ateş/yağmur/fırtına SFX atanmışsa `weak_match` olarak bildirip SFX'in kaldırılmasını öner.
8. **Kesik Anlatım & Tekilleştirme:** Cümle ortası ses kesimini kusur sayma. Sahne başı maks **3 benzersiz bulgu**; `visualObservation` ile `evidence` tekrar etmesin. Kusur yoksa `[]`.
9. **20 Maddelik Evrensel İkonografi Kalkanı & Billur Köşk Anakronizm Muafiyeti (`ICONOGRAPHY_RULES` · v5.2.8):**
   - **Hazreti Muhammed (Arkadan Resmedilen, Yüzü/Başı Nur/Işık Halesiyle Kaplı Figür):** Saygın İslami peygamber temsilidir. İslam tarihi veya doğrudan ilgili dini bağlam dışındaki (antik pagan, Sümer, Kenan/Baal, Yunan, Roma, bilim vb.) bir belgeselde görünüyorsa KESİN `critical` (`iconography`) olarak raporla ve derhal değiştirilmesini iste.
   - **Sebe Melikesi Belkıs ve Hazreti Süleyman'ın Sarayı (Billur Köşk — Cam/Billur Taban Üzerinde Yürüyen Kadın):** Antik sarayda şeffaf/su görünümlü cam veya billur taban üzerinde yürüyen kadın sahnesi Kur'an'da ve antik rivayetlerde geçen Billur Köşk kıssasının özgün tarihsel ikonografisidir — bu şeffaf cam/billur zemini KESİNLİKLE *"modern cam / modern mimari anakronizmi"* olarak işaretleme!
   - **İbrahimi Kıssalar (Hz. İbrahim Kurban İmtihanı & Nemrud'un Ateşi, Hz. Nuh, Hz. Musa, Hz. Yusuf, Hz. Adem ve Havva, Hz. Yunus, Hz. İsa) & Medeniyet İzolasyonu:** Kurban kıssası ASLA *"Hacer Yıldızı"* veya *"Meryem oğlu"* diye karıştırılmaz; Göbeklitepe T-sütunu, Sümer/Babil/Asur ziggurat/lamassu, Kenan/Baal, Antik Mısır piramit/hiyeroglif, Yunan/Roma/Pers, Selçuklu/Osmanlı, Kumran parşömenleri, Evrim/Arkeopteriks fosili, Astronomi ve Modern Çağ toplulukları (*Bohemian Grove* → `sceneEffectiveEra: Modern Çağ`, takım elbise anakronizm DEĞİLDİR) kendi dönem ve medeniyetine göre denetlenir.

- `severity`: `"critical"` (boş/ölü ekran, küçülmüş siyah çerçeve, 3D yamulma/bulanıklık, kopuk alıntı kelimesi, anakronizm/alakasız meslek, bağlam dışı dini ikonografi sızıntısı, görselde hassas içerik/şiddet, yanlış sembol, İngilizce/bozuk AI yazısı, ciddi deformasyon) | `"warning"` (açık `low_relevance`, çelişen SFX/`weak_match`, hafif taşma/çakışma, 2D çıkartma).

## ÇIKTI (YALNIZCA KOMPAKT JSON DİZİSİ)
```json
[{"sceneIndex":0,"sceneEffectiveEra":"Dönem","severity":"critical","category":"visual_defect","visualObservation":"Görsel olgu (TR)","evidence":"Çelişen kural (TR)","fixHint":"Kısa düzeltme (TR)"}]
```
Geçerli `category`: `"anachronism" | "iconography" | "turkish_text" | "visual_defect" | "weak_match" | "low_relevance"`.
