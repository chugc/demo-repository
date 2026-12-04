![Auto Assign](https://github.com/chugc/demo-repository/actions/workflows/auto-assign.yml/badge.svg)

![Proof HTML](https://github.com/chugc/demo-repository/actions/workflows/proof-html.yml/badge.svg)

# Welcome to your organization's demo respository
This code repository (or "repo") is designed to demonstrate the best GitHub has to offer with the least amount of noise.

The repo includes an `index.html` file (so it can render a web page), two GitHub Actions workflows, and a CSS stylesheet dependency.

---

## 🎭 3D ক্যারেক্টার — সাতজন, এক সিংহাসন

`assets/characters/` এ **সাতটা বডি** — তুমি (player), খুনি, উজির, সৈনিক, পতাকাবাহক, ভাঁড়, বিদ্রোহী (ভলিউমেট্রিক SVG)।
`index-characters.html` — গ্যালারি; কার্ডে ক্লিক করলে সেই বডির গায়ে **রাজপোশাক** পরে।

- প্রতিটা `.svg` স্বাধীন: `.head`, `.weapon` (আর সৈনিকের `.hat`) গ্রুপ আছে (অ্যানিমেশনের হুক)
- **`royalkit.svg`** আলাদা একটা অ্যাসেট — শুধু মুকুট + খোলা রয়াল রোব + এর্মিন কলার। কোনো আলাদা "রাজা" বডি নেই; **যে-ই রাজাকে মারবে, তার গায়ে এই কিট বসে**
- কিট দুই ভাগে বসে: `.kit-behind` (রোব) বডির **পিছনে**, `.kit-front` (কলার + চেইন + মুকুট) বডির **সামনে** — তাই দেখতে কেউ পোশাক পরা লাগে, স্টিকার লাগানো না
- খেলার `index.html` **এই একই ফাইলগুলোই** ব্যবহার করে — তাই গেম বদলালেও চরিত্র এক থাকে

## 🗡️ রাজমহলের ছায়া (Murder) — সাতজন, এক সিংহাসন

`index.html` একটাই ফাইলে পুরো খেলা — বাইরের কোনো lib নেই, চরিত্রগুলো `assets/` থেকে।

**কাস্ট:** ৭ জন — **তুমি** (player) + ৬ AI: খুনি (ছুরি), উজির (ষড়যন্ত্র), সৈনিক (তলোয়ার), পতাকাবাহক (পতাকা), ভাঁড় (মারোট), বিদ্রোহী (মশাল)। কোনো রানী নেই, কোনো নির্দিষ্ট রাজা নেই।

**নিয়ম:**
1. সিংহাসনে একটাই সিট — যেই বসে তার গায়ে **রাজপোশাক + মুকুট** (একই `royalkit.svg`, সবার জন্য)।
2. রাজা দুর্বল হলে **হলুদ ঝলক** জ্বলে — তখন `STAB`; রাজাকে মারলেই পোশাকটা **তোমার**।
3. রাজা হলে **সবাই তোমার পিছনে** — ছুরি আসার আগেই `GRAB`।
4. ধরতে ব্যর্থ হলে সে-ই রাজা; মাঝে মাঝে **বিদ্রোহী** সিংহাসন ভাঙতে আসে — `SMASH` দিয়ে বাঁচাও।
5. সিংহাসন ভাঙলে দৌড় শেষ (স্কোর + সেরা স্কোর দেখা যায়)।

- মোবাইল + ডেস্কটপ (portrait/landscape দুটোই সাপোর্টেড)
- `Space` / `Enter` = আক্রমণ; যেকোনো চরিত্রে ট্যাপও কাজ করে
- স্ট্রিক বাড়লে স্কোর বেশি; সেরা স্কোর `localStorage`-এ
