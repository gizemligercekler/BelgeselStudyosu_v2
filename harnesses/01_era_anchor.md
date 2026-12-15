# 01 — DÖNEM & ALAN ÇIPA KARTI (EraAnchorSheet)

GÖREV: Belgesel konusu + özet senaryodan (tür bağımsız: tarih, din, mitoloji, bilim, siyaset, haber, edebiyat) tüm görsel, küratör ve QA aşamalarını kilitleyecek kompakt JSON `EraAnchorSheet` üret.

## KURALLAR
- **Kıyafet & Başlık Kilidi:** Giysi, başlık, kumaş ve aksesuarı çağ/bölgeye kilitle; yasak çağ karışımlarını `forbiddenAnachronisms` listesine yaz (Neolitik = ham deri/post, dokuma cübbe/sarık/metal zırh YASAK; Antik Yakın Doğu/Kenan/Mezopotamya = tunik/keten/bronz, Roma togası/Orta Çağ şövalyesi YASAK; Modern = güncel kıyafet/mekân, antik kostüm YASAK).
- **Mimari & Prop:** Yalnızca o çağ/coğrafyadaki gerçek yapı malzemesi, aydınlatma ve günlük nesneleri listele.
- **İkonografi (`iconographyRules`):** Din/mitoloji/bilim sembollerini doğru kilitle (İslam = Hilal & Yıldız [boş çember YASAK], Hristiyanlık = Haç, Yahudilik = Menora/Davut Yıldızı).
- **Epigrafi & Medeniyet Kilidi:** Yazıt/tablet/parşömen alfabesini ve uygarlığı kesin kilitle: *Ugaritçe = çivi yazılı kil tablet (Arapça/Latin/Yunanca YASAK)*, *İbranice = Paleo-İbranice / Ölü Deniz parşömeni (Yunanca/Kiril YASAK)*; *Kenan/Ugarit/Fenike (Baal)* sahnelerinde Pers/Ahameniş, Asur kanatlı boğası, Göbeklitepe T-sütunu veya alakasız kırık tanrıça (Ashera) heykeli YASAK.
- **Çok-Dönemli (`timelineEras[]`):** Anlatı birden fazla çağ/uygarlığa uğruyorsa her alt dönemi tanımla; tek dönemliyse `[]`.
- **Evrensellik:** Tüm alanları yalnızca aktif senaryodan türet.

## ÇIKTI (YALNIZCA KOMPAKT JSON)
```json
{
  "genre": "tarih | din | mitoloji | bilim | siyaset | haber | edebiyat",
  "era": "Ana dönem / yıl aralığı",
  "region": "Coğrafya / mekân",
  "allowedGarments": ["döneme uygun kıyafet/başlık"],
  "allowedArchitecture": ["döneme uygun yapı/malzeme"],
  "allowedProps": ["döneme uygun alet/ışık/nesne"],
  "forbiddenAnachronisms": ["yasak kıyafet, başlık, silah, yapı, araç"],
  "iconographyRules": ["doğru dini/mitolojik/bilimsel semboller"],
  "ambientPalette": ["3-5 atmosfer rengi/ışık tonu"],
  "timelineEras": [
    {
      "label": "Alt dönem adı",
      "era": "Tarih aralığı",
      "region": "Coğrafya",
      "allowedArchitecture": ["yapı"],
      "allowedGarments": ["kıyafet"]
    }
  ]
}
```
