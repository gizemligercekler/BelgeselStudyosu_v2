# 01 — DİNAMİK DÖNEM & ALAN ÇIPA KARTI (EraAnchorSheet)

GÖREV: Verilen belgesel konusu + özet senaryodan (tür bağımsız: tarih, din, mitoloji, bilim, siyaset, haber, edebiyat) tüm görsel üretim, küratörlük ve QA aşamalarını kilitleyecek tek kompakt JSON `EraAnchorSheet` üret.

## ZORUNLU KURALLAR
- **Dönem Kıyafeti & Başlık Kilidi:** Kıyafet, başlık, kumaş ve aksesuarı çağ/bölgeye sıkıca bağla; yanlış çağ karışımını `forbiddenAnachronisms` listesine açıkça yaz:
  - Neolitik/Prehistorik: ham deri/post/ilkel lif serbest; dokuma cübbe, Arap başörtüsü/sarık, metal zırh, modern giysi YASAK.
  - Antik Yakın Doğu / Kenan / Baal / Mezopotamya: döneme özgü tunik/keten/bronz/taş kabartma; Orta Çağ şövalyesi, Roma togası veya modern kıyafet YASAK.
  - Modern siyaset / bilim / haber: güncel resmi/saha kıyafeti ve modern mekan; antik kostüm, tarihi kostüm/kalkan YASAK.
- **Mimari & Prop Kilidi:** Sadece o yüzyılda ve coğrafyada fiilen var olan yapı malzemesi, aydınlatma, yazı aracı ve günlük nesneleri listele.
- **Dini & Mitolojik İkonografi Kuralları:** Konuda geçen din, inanç, mitoloji veya bilimsel sembollerin tarihsel/kültürel olarak doğru görsel karşılıklarını `iconographyRules` içinde net belirt (İslam = Hilal & Yıldız [asla boş çember değil], Hristiyanlık = Haç, Yahudilik = Menora/Davut Yıldızı; diğer medeniyetlerde kaynak-sadık semboller).
- **Çok-Dönemli Belgeseller (`timelineEras[]`):** Belgesel ana dönem dışında birden fazla çağa, uygarlığa veya günümüze de uğruyorsa (ör. Göbeklitepe → Çatalhöyük → Sümer → Günümüz; veya Baal: Tunç Çağı Kenan → Demir Çağı → Modern Arkeoloji; ya da bilim/siyaset/haber tarihi), her alt dönemi opsiyonel `timelineEras[]` dizisinde açıkça tanımla. Tek dönemli belgesellerde `timelineEras` boş dizi `[]` olabilir.
- **Evrensellik:** Tek bir konuya sabitlenme; her alan girdi senaryosundan dinamik türetilir.

## ÇIKTI FORMATI (YALNIZCA KOMPAKT JSON NESNESİ)
```json
{
  "genre": "tarih | din | mitoloji | bilim | siyaset | haber | edebiyat",
  "era": "Kesin ana dönem / yüzyıl / yıl aralığı",
  "region": "Coğrafya / bölge / mekan",
  "allowedGarments": ["döneme uygun kıyafet/başlık/kumaş"],
  "allowedArchitecture": ["döneme uygun yapı/malzeme/mekan"],
  "allowedProps": ["döneme uygun alet/aydınlatma/nesne"],
  "forbiddenAnachronisms": ["kesin yasak kıyafet, başlık, silah, yapı, araç, teknoloji"],
  "iconographyRules": ["doğru dini/mitolojik/bilimsel sembol kuralları"],
  "ambientPalette": ["3-5 ana atmosfer rengi/ışık tonu"],
  "timelineEras": [
    {
      "label": "Alt dönem / uygarlık / bağlam adı",
      "era": "Alt dönem tarih aralığı",
      "region": "Alt dönem coğrafyası / mekanı",
      "allowedArchitecture": ["bu alt döneme uygun yapı/mekan"],
      "allowedGarments": ["bu alt döneme uygun kıyafet/başlık"]
    }
  ]
}
```
