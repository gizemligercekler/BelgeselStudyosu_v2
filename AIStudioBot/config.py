from pathlib import Path

# Prompt dosyasinin yolu
PROMPT_DOSYASI = Path(r"C:\Users\lener\Desktop\code\python\AIStudioBot\prompts.txt")

# Indirilen gorsellerin kaydedilecegi klasor (yoksa otomatik olusturulur)
CIKTI_KLASORU = Path(r"C:\Users\lener\Desktop\code\python\AIStudioBot\ciktilar")

# Chrome uzaktan hata ayiklama adresi (chrome_baslat.bat ile uyumlu)
CHROME_DEBUG_URL = "http://127.0.0.1:9222"

# Chrome CDP baslatma bayraklari (Restore Pages balonunu ve hata diyaloglarini engeller)
CHROME_LAUNCH_FLAGS = [
    "--remote-debugging-port=9222",
    "--hide-crash-restore-bubble",
    "--disable-session-crashed-bubble",
    "--noerrdialogs",
    "--disable-features=Translate",
    "--disable-translate",
]

# Sayfa / yeni sohbet / ayar hazirligi icin maksimum bekleme suresi (saniye)
HAZIRLIK_ZAMAN_ASIMI_SN = 25

# Gorsel uretimi icin maksimum bekleme suresi (saniye)
URETIM_ZAMAN_ASIMI_SN = 120

# Google Flow video uretimi icin maksimum bekleme suresi (saniye)
VIDEO_URETIM_ZAMAN_ASIMI_SN = 180

# Ingilizce promptta tam kelime olarak aranacak 2K ipuclari
IKI_K_IPUCU_EN = [
    # Parsomen, kitap, el yazmasi, tomar
    "scroll", "scrolls", "parchment", "vellum", "papyrus",
    "manuscript", "manuscripts", "codex", "codices",
    "book", "books", "tome", "folio", "page", "pages",
    "scripture", "scriptures", "torah", "gospel", "bible", "quran",
    # Yazi, yazit, alfabe, kaligrafi, kazima
    "inscription", "inscriptions", "inscribed",
    "writing", "written", "handwriting", "handwritten",
    "calligraphy", "alphabet", "letter", "letters",
    "script", "text", "glyph", "glyphs", "epigraphy",
    "tablet", "tablets", "stele", "chiseled", "engraved",
    "scribe", "ink", "inkpot", "inkwell", "reed pen", "quill",
    "ledger", "cylinder seal", "signet",
    # Antik diller ve alfabeler
    "hebrew", "syriac", "musnad", "aramaic", "coptic",
    "greek", "arabic", "cuneiform", "hieroglyph", "hieroglyphs",
    # Yakin cekim / makro
    "close-up", "close up", "closeup", "macro", "detail shot", "extreme close",
]

# Turkce sahne basliginda aranacak 2K ipuclari
IKI_K_IPUCU_TR = [
    "yazı", "yazi", "yazma", "yazıt", "yazit", "el yazma",
    "parşömen", "parsomen", "metin", "kitap", "alfabe", "harf",
    "tomar", "levha", "kitabe", "mühür", "muhur",
    "tevrat", "incil", "kuran", "makro", "yakın çekim", "yakin cekim",
]