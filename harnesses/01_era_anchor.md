# 01 — DİNAMİK DÖNEM & ALAN ÇIPA KARTI (EraAnchorSheet)

GÖREV: Belgesel konusu + özet senaryodan (tür bağımsız: tarih, din, mitoloji, bilim, siyaset, haber, edebiyat) tüm görsel üretim, küratörlük ve QA aşamalarını kilitleyecek tek kompakt JSON `EraAnchorSheet` üret.

## ZORUNLU KURALLAR
- **Dönem Kıyafeti & Başlık Kilidi:** Kıyafet, başlık, kumaş ve aksesuarı çağ/bölgeye sıkıca bağla; yanlış çağ karışımını `forbiddenAnachronisms` içine yaz:
  - Neolitik/Prehistorik: ham deri/post/ilkel lif serbest; dokuma cübbe, Arap başörtüsü/sarık, metal zırh, modern giysi YASAK.
  - Antik Yakın Doğu / Kenan / Baal / Mezopotamya: döneme özgü tunik/keten/bronz/taş kabartma; Orta Çağ şövalyesi, Roma togası, modern kıyafet YASAK.
  - Modern siyaset/bilim/haber: güncel resmi/saha kıyafeti ve modern mekan; antik/tarihi kostüm veya kalkan YASAK.
- **Mimari & Prop Kilidi:** Yalnızca o yüzyıl/coğrafyada fiilen var olan yapı malzemesi, aydınlatma, yazı aracı ve günlük nesneleri listele.
- **İkonografi Kuralları (`iconographyRules`):** Din, inanç, mitoloji ve bilim sembollerinin tarihsel/kültürel doğru karşılıklarını belirt (İslam = Hilal & Yıldız [asla boş çember değil], Hristiyanlık = Haç, Yahudilik = Menora/Davut Yıldızı; diğer uygarlıklarda kaynak-sadık semboller).
- **Çok-Dönemli Belgeseller (`timelineEras[]`):** Anlatı birden fazla çağa, uygarlığa veya günümüze uğruyorsa (ör. Göbeklitepe → Çatalhöyük → Sümer → Günümüz; veya Tunç Çağı → Demir Çağı → Modern Arkeoloji) her alt dönemi `timelineEras[]` içinde tanımla; tek dönemliyse `[]` bırak.
- **Evrensellik:** Tek konuya sabitlenme; tüm alanları girdi senaryosundan dinamik türet.

## ÇIKTI FORMATI (YALNIZCA KOMPAKT JSON NESNESİ)
```json
{
  "genre": "tarih | din | mitoloji | bilim | siyaset | haber | edebiyat",
  "era": "Kesin ana dönem / yıl aralığı",
  "region": "Coğrafya / mekan",
  "allowedGarments": ["döneme uygun kıyafet/başlık/kumaş"],
  "allowedArchitecture": ["döneme uygun yapı/malzeme/mekan"],
  "allowedProps": ["döneme uygun alet/aydınlatma/nesne"],
  "forbiddenAnachronisms": ["kesin yasak kıyafet, başlık, silah, yapı, araç, teknoloji"],
  "iconographyRules": ["doğru dini/mitolojik/bilimsel sembol kuralları"],
  "ambientPalette": ["3-5 ana atmosfer rengi/ışık tonu"],
  "timelineEras": [
    {
      "label": "Alt dönem / uygarlık adı",
      "era": "Alt dönem tarih aralığı",
      "region": "Alt dönem coğrafyası / mekanı",
      "allowedArchitecture": ["alt döneme uygun yapı/mekan"],
      "allowedGarments": ["alt döneme uygun kıyafet/başlık"]
    }
  ]
}
```
