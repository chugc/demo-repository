![Auto Assign](https://github.com/chugc/demo-repository/actions/workflows/auto-assign.yml/badge.svg)

![Proof HTML](https://github.com/chugc/demo-repository/actions/workflows/proof-html.yml/badge.svg)

# Welcome to your organization's demo respository
This code repository (or "repo") is designed to demonstrate the best GitHub has to offer with the least amount of noise.

The repo includes an `index.html` file (so it can render a web page), two GitHub Actions workflows, and a CSS stylesheet dependency.

---

## 🎭 3D ক্যারেক্টার

`assets/characters/` এ চারটা চরিত্র — **রাজা, খুনি, গার্ড, রানী** (ভলিউমেট্রিক SVG)।
`index-characters.html` — গ্যালারি (হোভার/টাচে 3D টিল্ট)।

- প্রতিটা `.svg` স্বাধীন: `.head`, `.crown`, `.weapon` গ্রুপ আছে (অ্যানিমেশনের হুক)
- খেলার `index.html` **এই একই ফাইলগুলোই** ব্যবহার করে — তাই গেম বদলালেও চরিত্র এক থাকে
- এখনো **গার্ড** আর **রানী** খেলায় বসানো হয়নি (রিজার্ভ)

## 🗡️ রাজমহলের ছায়া (Murder)

`index.html` একটাই ফাইলে পুরো খেলা — বাইরের কোনো lib নেই, চরিত্রগুলো `assets/` থেকে।

**নিয়ম (চেইন):**
1. তুমি **খুনি** — সামনে রাজা। রাজাকে মারো।
2. রাজা মরলেই **তুমিই রাজা**।
3. কিন্তু তোমার **পিছনে নতুন খুনি** ছুরি তুলে আসে (রাজা পিছু ফেরে, "!" দেখায়)।
4. সে মারার **আগেই** তাকে ধরো — না পারলে সে তোমাকে মারবে, আর **সে-ই রাজা** হবে।
5. তখন তুমি আবার তার পিছনে খুনি — চেইন চলতেই থাকে।

- মোবাইল + ডেস্কটপ (portrait/landscape দুটোই সাপোর্টেড)
- `Space` / `Enter` = আক্রমণ
- স্ট্রিক বাড়লে স্কোর বেশি; সেরা স্কোর `localStorage`-এ
