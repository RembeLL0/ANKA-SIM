# ANKA-SIM · Tanıtım Günü

ANKA-HUT tanıtım günü uçuş oyunu.

## Kurulum (Windows)

1. Sağdaki **Releases** bölümünden en son `ANKA-SIM-Setup-x.y.z.exe` dosyasını indir.
2. Çalıştır. Windows "bilinmeyen yayımcı" uyarısı verirse **Ek bilgi → Yine de çalıştır**'a bas (uygulama imzasız).
3. Masaüstündeki **ANKA-SIM** kısayoluyla aç. Oyun tam ekran açılır.

Kurulum istemiyorsan depoyu indirip `index.html` dosyasını tarayıcıda açman da yeterli.

## Oyun

- **Görev modu:** 8 halkalık parkuru süre bitmeden tamamla, piste yumuşak in. Ödül hakkı buradan kazanılır.
- **Sınırsız mod:** Rastgele halkalar ve engeller. Halka geçtikçe yakıt kazanırsın; en yüksek skor kazanır.
- Her iki modun sıralaması bilgisayarda tutulur.

| Tuş | İşlev |
|---|---|
| W / S | Gaz |
| ← → | Yatış (dönüş) |
| ↑ ↓ | Burun |
| C | Kamera |
| Boşluk / R | Baştan başla |
| Esc | Duraklat |
| F11 | Tam ekran aç/kapa |
| Ctrl+Q | Çıkış |

## Geliştirme

```
npm install
npm start        # uygulamayı aç
npm run dist     # dist/ içine Setup.exe üret
```

## Kaynaklar

- [three.js](https://threejs.org) (MIT)
- Asfalt ve çim dokuları: [Poly Haven](https://polyhaven.com) `asphalt_02`, `aerial_grass_rock` (CC0)
