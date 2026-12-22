"""Zero-paid-API multilingual hybrid product search & suggestion service.

Combines three complementary layers so public, customer, partner, and vendor
users can search products naturally in English, Hindi (Devanagari), Hinglish,
Bengali (script), and Banglish — including spelling typos:

1. **Multilingual Synonym & Transliteration Knowledge Base** (DB-backed via
   ``ProductSearchAlias`` with built-in defaults covering every Subidha
   furniture, home appliance, and kitchen appliance category).
2. **Local Multilingual Vector Search** using ``fastembed`` (ONNX Runtime,
   ``intfloat/multilingual-e5-small``, 384-dim, zero paid API). Vectors are
   stored as compact normalized ``float32`` bytes in ``ProductSearchIndex`` so
   it works identically on SQLite (dev) and PostgreSQL 16 (production) without
   ``pgvector``. Automatically degrades to Layer 1 + Layer 3 if ``fastembed``
   or model weights are unavailable.
3. **Phonetic + Character N-Gram Fuzzy Matching** for typos and regional
   spelling variations (e.g. ``palank``/``palang``, ``dinning``/``dining``,
   ``inviter``/``inverter``, ``almirha``/``almirah``, ``bichna``/``bichana``).

Strictly read-only for search queries; never touches financial or EMI logic.
"""
from __future__ import annotations

import hashlib
import logging
import math
import re
import struct
import threading
import time
import unicodedata
from dataclasses import dataclass
from difflib import SequenceMatcher
from typing import Iterable, Sequence

from django.conf import settings
from django.db.models import QuerySet
from django.utils import timezone

logger = logging.getLogger(__name__)

# Optional local ML dependencies (zero paid API).
try:
    import numpy as _np  # type: ignore
except ImportError:  # pragma: no cover - graceful fallback when numpy absent
    _np = None

try:
    from fastembed import TextEmbedding as _FastEmbedTextEmbedding  # type: ignore
except ImportError:  # pragma: no cover - graceful fallback when fastembed absent
    _FastEmbedTextEmbedding = None


# ---------------------------------------------------------------------------
# Curated multilingual concept dictionary (covers all 34+ catalog subcategories)
# ---------------------------------------------------------------------------

DEFAULT_MULTILINGUAL_CONCEPTS: tuple[dict, ...] = (
    {
        "concept_key": "bed",
        "display_label_en": "Bed",
        "display_label_bn": "খাট / পালঙ্ক",
        "display_label_hi": "पलंग / बेड",
        "match_terms": ["bed", "diwan", "divan", "cot", "bedstead"],
        "aliases": [
            "bed", "beds", "double bed", "single bed", "king bed", "queen bed",
            "box bed", "storage bed", "wooden bed", "bed frame", "cot", "diwan", "divan",
            "palang", "palank", "plang", "bichana", "bichhana", "bichna", "bichona",
            "bichhauna", "bistar", "bistra", "khat", "khater", "khatiya", "khatia",
            "charpai", "charpoy", "chaukhat", "chawki", "chowki", "dewan", "shayan",
            "palang Box", "box palang", "double palang", "wooden palang",
            "पलंग", "बेड", "बिस्तर", "बिछौना", "बिछाना", "खाट", "खटिया", "चारपाई",
            "दीवान", "डबल बेड", "सिंगल बेड", "बॉक्स बेड", "लकड़ी का पलंग", "सोने का बिस्तर",
            "খাট", "পালঙ্ক", "পালং", "বিছানা", "শয্যা", "ডিভান", "চৌকি", "ডবল খাট",
            "সিঙ্গল খাট", "বক্স খাট", "কাঠের খাট", "ডাবল বেড", "খাট পালঙ্ক",
        ],
    },
    {
        "concept_key": "sofa-cum-bed",
        "display_label_en": "Sofa Cum Bed",
        "display_label_bn": "সোফা কাম বেড",
        "display_label_hi": "सोफा कम बेड",
        "match_terms": ["sofa cum bed", "sofacumbed", "convertible sofa"],
        "aliases": [
            "sofa cum bed", "sofa bed", "folding bed", "convertible sofa",
            "daybed", "sleeper sofa", "sofa palang", "foldable bed", "diwan sofa",
            "সোফা কাম বেড", "ফোল্ডিং বেড", "সোফা বেড",
            "सोफा कम बेड", "फोल्डिंग बेड", "सोफा बेड",
        ],
    },
    {
        "concept_key": "sofa",
        "display_label_en": "Sofa",
        "display_label_bn": "সোফা",
        "display_label_hi": "सोफा",
        "match_terms": ["sofa", "couch", "settee", "recliner", "l-shape sofa"],
        "aliases": [
            "sofa", "sofas", "sofa set", "couch", "settee", "recliner", "l shape sofa",
            "3 seater", "5 seater", "corner sofa", "shofa", "sopha", "gaddi", "baithak",
            "সোফা", "সোফা সেট", "গদি সোফা", "বসার সোফা", "রেক্লাইনার",
            "सोफा", "सोफा सेट", "बैठक", "कोच", "रिक्लाइनर", "एल शेप सोफा",
        ],
    },
    {
        "concept_key": "mattress",
        "display_label_en": "Mattress",
        "display_label_bn": "গদি / তোশক",
        "display_label_hi": "गद्दा",
        "match_terms": ["mattress", "foam", "orthopedic mattress", "spring mattress"],
        "aliases": [
            "mattress", "mattresses", "matress", "matres", "foam mattress",
            "orthopedic", "spring mattress", "coir mattress", "gadda", "gada",
            "godi", "gaddi", "toshok", "toshak", "toshuk", "bichana godi",
            "গদি", "তোশক", "তশক", "ফোম", "ম্যাট্রেস", "বিছানার গদি",
            "गद्दा", "मैट्रेस", "फोम गद्दा", "रुई का गद्दा", "ऑर्थोपेडिक गद्दा",
        ],
    },
    {
        "concept_key": "wardrobe",
        "display_label_en": "Wardrobe / Almirah",
        "display_label_bn": "আলমারি / ওয়ারড্রোব",
        "display_label_hi": "अलमारी / वॉर्डरोब",
        "match_terms": ["wardrobe", "almirah", "almari", "cupboard", "closet"],
        "aliases": [
            "wardrobe", "wardrobes", "almirah", "almari", "almira", "almirha",
            "cupboard", "closet", "godrej", "steel almirah", "wooden almirah",
            "kapda almari", "kaporer almari", "kabard", "kabat", "baksa", "vault",
            "আলমারি", "আলমিরা", "ওয়ারড্রোব", "ওয়ার্ডরোব", "কাপড়ের আলমারি", "কাবার্ড", "স্টিল আলমারি",
            "अलमारी", "वॉर्डरोब", "अलमीरा", "कपड़े की अलमारी", "कपबोर्ड", "तिजोरी",
        ],
    },
    {
        "concept_key": "alna",
        "display_label_en": "Alna / Cloth Stand",
        "display_label_bn": "আলনা",
        "display_label_hi": "कपड़ा स्टैंड / अलना",
        "match_terms": ["alna", "cloth stand", "clothes rack", "garment rack"],
        "aliases": [
            "alna", "alana", "alnah", "cloth stand", "clothes stand", "clothes rack",
            "garment rack", "dress stand", "towel stand", "kapda stand", "kapra stand",
            "kapda sukhane ka stand", "kaporer alna", "jama kaporer stand",
            "আলনা", "কাপড়ের আলনা", "কাপড় রাখার স্ট্যান্ড", "জামা কাপড়ের স্ট্যান্ড",
            "अलना", "कपड़ा स्टैंड", "कपड़े रखने का स्टैंड", "हैंगर स्टैंड",
        ],
    },
    {
        "concept_key": "dining-table",
        "display_label_en": "Dining Table",
        "display_label_bn": "ডাইনিং টেবিল",
        "display_label_hi": "डाइनिंग टेबल",
        "match_terms": ["dining", "dinning", "dining table", "dining set"],
        "aliases": [
            "dining table", "dinning table", "dining", "dinning", "dining set",
            "dining chair", "khane ki table", "khana table", "khabar table",
            "khawar table", "4 seater dining", "6 seater dining",
            "ডাইনিং টেবিল", "ডাইনিং", "খাওয়ার টেবিল", "খাবারের টেবিল", "ডাইনিং সেট",
            "डाइनिंग टेबल", "डाइनिंग", "खाने की मेज", "खाने की टेबल", "डाइनिंग सेट",
        ],
    },
    {
        "concept_key": "dressing-table",
        "display_label_en": "Dressing Table",
        "display_label_bn": "ড্রেসিং টেবিল / আয়না",
        "display_label_hi": "ड्रेसिंग टेबल / आईना",
        "match_terms": ["dressing table", "dressing", "dresser", "vanity"],
        "aliases": [
            "dressing table", "dressing", "dresser", "vanity table", "mirror table",
            "aaina", "aina", "ayna", "shringar table", "makeup table", "sajgoj table",
            "ড্রেসিং টেবিল", "ড্রেসিং", "আয়না", "আয়না টেবিল", "সাজগোজের টেবিল", "ভ্যানিটি",
            "ड्रेसिंग टेबल", "ड्रेसिंग", "आईना", "शीशा", "श्रृंगार टेबल", "मेकअप टेबल",
        ],
    },
    {
        "concept_key": "center-table",
        "display_label_en": "Center Table",
        "display_label_bn": "সেন্টার টেবিল / টি টেবিল",
        "display_label_hi": "सेंटर टेबल / टी टेबल",
        "match_terms": ["center table", "centre table", "coffee table", "tea table"],
        "aliases": [
            "center table", "centre table", "coffee table", "tea table", "tea poy",
            "teapoy", "glass table", "chai table", "chayer table", "majher table",
            "সেন্টার টেবিল", "টি টেবিল", "কফি টেবিল", "টিপয়", "কাঁচের টেবিল",
            "सेंटर टेबल", "टी टेबल", "कॉफी टेबल", "टीपॉय", "चाय की मेज",
        ],
    },
    {
        "concept_key": "office-table",
        "display_label_en": "Office / Study Table",
        "display_label_bn": "অফিস / পড়ার টেবিল",
        "display_label_hi": "ऑफिस / पढ़ने की मेज",
        "match_terms": ["office table", "study table", "computer table", "desk", "work desk"],
        "aliases": [
            "office table", "study table", "computer table", "desk", "work desk",
            "writing table", "laptop table", "padhai table", "porar table", "mej",
            "অফিস টেবিল", "পড়ার টেবিল", "কম্পিউটার টেবিল", "ডেস্ক", "টেবিল", "ল্যাপটপ টেবিল",
            "ऑफिस टेबल", "स्टडी टेबल", "कंप्यूटर टेबल", "पढ़ने की मेज", "डेस्क", "मेज",
        ],
    },
    {
        "concept_key": "bedside-stool",
        "display_label_en": "Bedside Table / Stool",
        "display_label_bn": "বেডসাইড টেবিল / টুল",
        "display_label_hi": "बेडसाइड टेबल / स्टूल",
        "match_terms": ["bedside", "stool", "bedside tool", "side table", "nightstand"],
        "aliases": [
            "bedside table", "bedside stool", "bedside tool", "side table", "nightstand",
            "stool", "tool", "tull", "chota table", "choto table", "pasher table", "morha",
            "বেডসাইড টেবিল", "টুল", "সাইড টেবিল", "ছোট টেবিল", "স্টুল", "খাটের পাশের টেবিল",
            "बेडसाइड टेबल", "स्टूल", "साइड टेबल", "छोटी मेज", "नाइटस्टैंड", "मोढ़ा",
        ],
    },
    {
        "concept_key": "chair",
        "display_label_en": "Chair",
        "display_label_bn": "চেয়ার",
        "display_label_hi": "कुर्सी",
        "match_terms": ["chair", "chairs", "office chair", "plastic chair", "wooden chair"],
        "aliases": [
            "chair", "chairs", "office chair", "study chair", "dining chair",
            "wooden chair", "plastic chair", "revolving chair", "kursi", "kurshi",
            "kedara", "cheyar", "boshbar chair",
            "চেয়ার", "কেদারা", "অফিস চেয়ার", "প্লাস্টিক চেয়ার", "কাঠের চেয়ার",
            "कुर्सी", "चेयर", "ऑफिस कुर्सी", "लकड़ी की कुर्सी", "प्लास्टिक कुर्सी",
        ],
    },
    {
        "concept_key": "easy-chair",
        "display_label_en": "Easy Chair",
        "display_label_bn": "ইজি চেয়ার / আরাম কেদারা",
        "display_label_hi": "इजी चेयर / आराम कुर्सी",
        "match_terms": ["easy chair", "armchair", "lounge chair", "rocking chair"],
        "aliases": [
            "easy chair", "aram chair", "aram kedara", "aram kursi", "rocking chair",
            "lounge chair", "armchair", "reclining chair", "relax chair",
            "ইজি চেয়ার", "আরাম কেদারা", "আরাম চেয়ার", "রকিং চেয়ার",
            "इजी चेयर", "आराम कुर्सी", "रॉकिंग चेयर", "आर्मचेयर",
        ],
    },
    {
        "concept_key": "cabinet",
        "display_label_en": "Cabinet / Storage",
        "display_label_bn": "ক্যাবিনেট / র‍্যাক",
        "display_label_hi": "कैबिनेट / स्टोरेज",
        "match_terms": ["cabinet", "crockery", "shoe rack", "bookshelf", "storage"],
        "aliases": [
            "cabinet", "storage cabinet", "crockery cabinet", "sideboard", "chest of drawers",
            "drawer", "chest", "shoe rack", "juta rack", "bookshelf", "book rack", "shelves",
            "baksho", "rak", "drawar",
            "ক্যাবিনেট", "ড্রয়ার", "জুতার র‍্যাক", "বুকশেল্ফ", "ক্রকারি ক্যাবিনেট",
            "कैबिनेट", "दराज", "जूता रैक", "किताब रैक", "स्टोरेज", "बुकशेल्फ",
        ],
    },
    {
        "concept_key": "showcase",
        "display_label_en": "Showcase",
        "display_label_bn": "শোকেস",
        "display_label_hi": "शोकेस",
        "match_terms": ["showcase", "display cabinet", "wall unit", "curio"],
        "aliases": [
            "showcase", "show case", "display unit", "display cabinet", "glass cabinet",
            "shokes", "sokes", "dekhane wala almari", "sajano almari",
            "শোকেস", "ডিসপ্লে ক্যাবিনেট", "কাঁচের শোকেস",
            "शोकेस", "डिस्प्ले कैबिनेट", "कांच की अलमारी",
        ],
    },
    {
        "concept_key": "tv-unit",
        "display_label_en": "TV Unit / Stand",
        "display_label_bn": "টিভি ইউনিট / স্ট্যান্ড",
        "display_label_hi": "टीवी यूनिट / स्टैंड",
        "match_terms": ["tv unit", "tv stand", "tv cabinet", "entertainment unit", "media console"],
        "aliases": [
            "tv unit", "tv stand", "tv cabinet", "tv rack", "tv trolley", "t.v. unit",
            "entertainment unit", "media console", "television stand", "led stand",
            "টিভি ইউনিট", "টিভি স্ট্যান্ড", "টিভি ক্যাবিনেট", "টিভি র‍্যাক",
            "टीवी यूनिट", "टीवी स्टैंड", "टीवी कैबिनेट", "टीवी रैक",
        ],
    },
    {
        "concept_key": "refrigerator",
        "display_label_en": "Refrigerator / Fridge",
        "display_label_bn": "ফ্রিজ / রেফ্রিজারেটর",
        "display_label_hi": "फ्रिज / रेफ्रिजरेटर",
        "match_terms": ["refrigerator", "fridge", "freezer"],
        "aliases": [
            "refrigerator", "fridge", "frige", "frij", "freez", "freezer", "deep freezer",
            "single door fridge", "double door fridge", "coolbox", "thanda machine",
            "ফ্রিজ", "রেফ্রিজারেটর", "ফ্রিজার", "ঠান্ডা করার মেশিন", "ডবল ডোর ফ্রিজ",
            "फ्रिज", "रेफ्रिजरेटर", "फ्रीजर", "डबल डोर फ्रिज", "सिंगल डोर फ्रिज",
        ],
    },
    {
        "concept_key": "air-conditioner",
        "display_label_en": "Air Conditioner (AC)",
        "display_label_bn": "এসি / এয়ার কন্ডিশনার",
        "display_label_hi": "एसी / एयर कंडीशनर",
        "match_terms": ["air conditioner", "ac", "split ac", "window ac", "inverter ac"],
        "aliases": [
            "air conditioner", "ac", "a.c.", "split ac", "window ac", "inverter ac",
            "1 ton ac", "1.5 ton ac", "2 ton ac", "esi", "ac machine",
            "এসি", "এয়ার কন্ডিশনার", "স্প্লিট এসি", "উইন্ডো এসি",
            "एसी", "एयर कंडीशनर", "स्प्लिट एसी", "विंडो एसी",
        ],
    },
    {
        "concept_key": "air-cooler",
        "display_label_en": "Air Cooler",
        "display_label_bn": "এয়ার কুলার / কুলার",
        "display_label_hi": "एयर कूलर / कूलर",
        "match_terms": ["air cooler", "cooler", "desert cooler", "room cooler"],
        "aliases": [
            "air cooler", "cooler", "coolar", "kular", "desert cooler", "personal cooler",
            "room cooler", "water cooler", "pankha cooler",
            "কুলার", "এয়ার কুলার", "রুম কুলার",
            "कूलर", "एयर कूलर", "डेजर्ट कूलर", "रूम कूलर",
        ],
    },
    {
        "concept_key": "fan",
        "display_label_en": "Fan",
        "display_label_bn": "পাখা / ফ্যান",
        "display_label_hi": "पंखा / फैन",
        "match_terms": ["fan", "ceiling fan", "table fan", "pedestal fan", "stand fan"],
        "aliases": [
            "fan", "ceiling fan", "table fan", "stand fan", "pedestal fan", "wall fan",
            "exhaust fan", "pankha", "pakha", "pankh", "hat pakha", "pankho", "hawa",
            "পাখা", "ফ্যান", "সিলিং ফ্যান", "টেবিল ফ্যান", "স্ট্যান্ড ফ্যান", "ইলেকট্রিক পাখা",
            "पंखा", "फैन", "सीलिंग फैन", "टेबल फैन", "स्टैंड फैन", "फर्राटा पंखा",
        ],
    },
    {
        "concept_key": "heater",
        "display_label_en": "Room Heater",
        "display_label_bn": "রুম হিটার",
        "display_label_hi": "रूम हीटर",
        "match_terms": ["heater", "room heater", "blower", "oil heater"],
        "aliases": [
            "heater", "room heater", "heat blower", "blower", "garam machine",
            "hiter", "heatar", "winter heater",
            "হিটার", "রুম হিটার", "ব্লোয়ার", "গরম করার মেশিন",
            "हीटर", "रूम हीटर", "ब्लोअर", "गर्म करने वाली मशीन",
        ],
    },
    {
        "concept_key": "induction",
        "display_label_en": "Induction Cooktop",
        "display_label_bn": "ইন্ডাকশন ওভেন",
        "display_label_hi": "इंडक्शन चूल्हा",
        "match_terms": ["induction", "cooktop", "electric stove"],
        "aliases": [
            "induction", "induction cooktop", "induction stove", "induction cooker",
            "electric chulha", "electric oven", "inducation", "indaksan",
            "ইন্ডাকশন", "ইন্ডাকশন ওভেন", "ইলেকট্রিক চুলা", "ইন্ডাকশন কুকার",
            "इंडक्शन", "इंडक्शन चूल्हा", "इंडक्शन कुकटॉप", "इलेक्ट्रिक चूल्हा",
        ],
    },
    {
        "concept_key": "inverter",
        "display_label_en": "Inverter & Battery",
        "display_label_bn": "ইনভার্টার ও ব্যাটারি",
        "display_label_hi": "इन्वर्टर / बैटरी",
        "match_terms": ["inverter", "inviter", "ups", "battery", "power backup"],
        "aliases": [
            "inverter", "inviter", "invertor", "invarter", "ups", "battery", "bettery",
            "power backup", "home ups", "current backup", "light backup", "stabilizer",
            "ইনভার্টার", "ব্যাটারি", "ইউপিএস", "কারেন্ট ব্যাকআপ",
            "इन्वर्टर", "बैटरी", "यूपीएस", "पावर बैकअप",
        ],
    },
    {
        "concept_key": "sound-system",
        "display_label_en": "Sound System / Speaker",
        "display_label_bn": "সাউন্ড সিস্টেম / স্পিকার",
        "display_label_hi": "साउंड सिस्टम / स्पीकर",
        "match_terms": ["sound system", "speaker", "home theatre", "soundbar", "woofer"],
        "aliases": [
            "sound system", "speaker", "spikar", "home theatre", "home theater",
            "soundbar", "bluetooth speaker", "dj box", "music system", "baja", "box",
            "সাউন্ড সিস্টেম", "স্পিকার", "হোম থিয়েটার", "সাউন্ডবার", "গান বাজানোর বক্স", "মাইক",
            "साउंड सिस्टम", "स्पीकर", "होम थिएटर", "साउंडबार", "बाजा", "म्यूजिक सिस्टम",
        ],
    },
    {
        "concept_key": "television",
        "display_label_en": "Television (TV)",
        "display_label_bn": "টিভি / টেলিভিশন",
        "display_label_hi": "टीवी / टेलीविजन",
        "match_terms": ["television", "tv", "smart tv", "led tv", "android tv"],
        "aliases": [
            "television", "tv", "t.v.", "smart tv", "led tv", "android tv", "google tv",
            "32 inch tv", "43 inch tv", "55 inch tv", "tivi", "televison", "lcd tv",
            "টিভি", "টেলিভিশন", "স্মার্ট টিভি", "এলইডি টিভি",
            "टीवी", "टेलीविजन", "स्मार्ट टीवी", "एलईडी टीवी",
        ],
    },
    {
        "concept_key": "washing-machine",
        "display_label_en": "Washing Machine",
        "display_label_bn": "ওয়াশিং মেশিন",
        "display_label_hi": "वॉशिंग मशीन",
        "match_terms": ["washing machine", "washer", "semi automatic", "front load", "top load"],
        "aliases": [
            "washing machine", "washing", "washig machine", "washer", "kapda dhone ki machine",
            "kapra dhoya machine", "kapor kachar machine", "semi automatic", "fully automatic",
            "front load", "top load", "wasing machine", "wshing machine",
            "ওয়াশিং মেশিন", "কাপড় কাচার মেশিন", "কাপড় ধোয়ার মেশিন",
            "वॉशिंग मशीन", "वाशिंग मशीन", "कपड़े धोने की मशीन",
        ],
    },
    {
        "concept_key": "water-geyser",
        "display_label_en": "Water Geyser",
        "display_label_bn": "গিজার / জল গরম মেশিন",
        "display_label_hi": "गीजर / वॉटर हीटर",
        "match_terms": ["geyser", "water geyser", "water heater", "immersion"],
        "aliases": [
            "geyser", "water geyser", "water heater", "gizer", "geezar", "gijar",
            "pani garam machine", "jol gorom machine", "bath heater", "instant geyser",
            "গিজার", "ওয়াটার হিটার", "জল গরম করার মেশিন", "পানি গরম মেশিন",
            "गीजर", "वॉटर हीटर", "पानी गर्म करने की मशीन",
        ],
    },
    {
        "concept_key": "dinner-set",
        "display_label_en": "Dinner Set",
        "display_label_bn": "ডিনার সেট / থালা বাসন",
        "display_label_hi": "डिनर सेट / बर्तन",
        "match_terms": ["dinner set", "dining set", "crockery", "plates"],
        "aliases": [
            "dinner set", "diner set", "crockery set", "thala bason", "thali set",
            "bartan set", "plate set", "melamine set", "opalware", "steel dinner set",
            "ডিনার সেট", "থালা বাসন", "ক্রকারি সেট", "প্লেট সেট",
            "डिनर सेट", "बर्तन सेट", "थाली सेट", "क्रॉकरी सेट",
        ],
    },
    {
        "concept_key": "electric-kettle-cooker",
        "display_label_en": "Electric Kettle & Cooker",
        "display_label_bn": "ইলেকট্রিক কেটলি ও কুকার",
        "display_label_hi": "इलेक्ट्रिक केतली / कुकर",
        "match_terms": ["kettle", "electric kettle", "rice cooker", "cooker"],
        "aliases": [
            "electric kettle", "kettle", "ketli", "rice cooker", "electric cooker",
            "cooker", "kukar", "tea kettle", "pani garam ketli", "cha banano ketli",
            "কেটলি", "ইলেকট্রিক কেটলি", "রাইস কুকার", "কুকার", "ভাত রান্নার কুকার",
            "केतली", "इलेक्ट्रिक केतली", "राइस कुकर", "कुकर", "प्रेशर कुकर",
        ],
    },
    {
        "concept_key": "juicer",
        "display_label_en": "Juicer",
        "display_label_bn": "জুসার / রস করার মেশিন",
        "display_label_hi": "जूसर",
        "match_terms": ["juicer", "juice maker", "blender"],
        "aliases": [
            "juicer", "juice maker", "juice machine", "jusar", "juser", "ras machine",
            "rosh machine", "blender", "smoothie maker",
            "জুসার", "জুস মেশিন", "রস করার মেশিন", "ব্লেন্ডার",
            "जूसर", "जूस मशीन", "रस निकालने की मशीन", "ब्लेंडर",
        ],
    },
    {
        "concept_key": "kitchen-chimney",
        "display_label_en": "Kitchen Chimney",
        "display_label_bn": "কিচেন চিমনি",
        "display_label_hi": "किचन चिमनी",
        "match_terms": ["chimney", "kitchen chimney", "range hood", "exhaust hood"],
        "aliases": [
            "chimney", "kitchen chimney", "chimni", "chimani", "dhua machine",
            "dhoa machine", "kitchen exhaust", "auto clean chimney", "range hood",
            "চিমনি", "কিচেন চিমনি", "রান্নাঘরের চিমনি", "ধোঁয়া বের করার মেশিন",
            "चिमनी", "किचन चिमनी", "धुआं निकालने वाली मशीन",
        ],
    },
    {
        "concept_key": "kitchen-rack",
        "display_label_en": "Kitchen Rack",
        "display_label_bn": "কিচেন র‍্যাক / রান্নাঘরের তাক",
        "display_label_hi": "किचन रैक",
        "match_terms": ["kitchen rack", "dish rack", "utensil rack", "trolley"],
        "aliases": [
            "kitchen rack", "utensil rack", "dish rack", "kitchen shelf", "bartan rack",
            "thala rack", "ranna ghor rack", "vegetable rack", "kitchen trolley", "spice rack",
            "কিচেন র‍্যাক", "রান্নাঘরের র‍্যাক", "বাসন রাখার র‍্যাক", "থালা র‍্যাক",
            "किचन रैक", "बर्तन रैक", "रसोई रैक", "सब्जी रैक",
        ],
    },
    {
        "concept_key": "mixer-grinder",
        "display_label_en": "Mixer Grinder",
        "display_label_bn": "মিক্সার গ্রাইন্ডার / মিক্সি",
        "display_label_hi": "मिक्सर ग्राइंडर / मिक्सी",
        "match_terms": ["mixer", "grinder", "mixer grinder", "mixie", "mixi"],
        "aliases": [
            "mixer grinder", "mixer", "grinder", "mixie", "mixi", "mikser", "miksar",
            "masala machine", "moshla machine", "pisne ki machine", "batna machine",
            "মিক্সার", "মিক্সি", "মিক্সার গ্রাইন্ডার", "মশলা বাটার মেশিন", "গ্রাইন্ডার",
            "मिक्सर", "मिक्सी", "मिक्सर ग्राइंडर", "मसाला पीसने की मशीन", "ग्राइंडर",
        ],
    },
    {
        "concept_key": "otg-microwave",
        "display_label_en": "OTG / Microwave Oven",
        "display_label_bn": "মাইক্রোওয়েভ / ওটিজি ওভেন",
        "display_label_hi": "माइक्रोवेव / ओटीजी ओवन",
        "match_terms": ["microwave", "otg", "oven", "baking oven"],
        "aliases": [
            "microwave", "microwave oven", "otg", "otg oven", "oven", "baking oven",
            "micro oven", "maikrowave", "oben", "cake oven", "grill oven",
            "মাইক্রোওয়েভ", "ওভেন", "ওটিজি", "মাইক্রো ওভেন", "কেক ওভেন",
            "माइक्रोवेव", "ओवन", "ओटीजी", "माइक्रोवेव ओवन", "बेकिंग ओवन",
        ],
    },
    {
        "concept_key": "wood-material",
        "display_label_en": "Teak / Sagwan Wood",
        "display_label_bn": "সেগুন কাঠ",
        "display_label_hi": "सागवान लकड़ी",
        "match_terms": ["sagwan", "teak", "shegun", "segun", "sonajhuri", "plyboard", "mdf"],
        "aliases": [
            "sagwan", "sagun", "segun", "shegun", "shagun", "teak", "teak wood",
            "lakdi", "kath", "kather", "wooden", "wood", "sonajhuri", "plywood", "plyboard",
            "সেগুন", "সেগুন কাঠ", "কাঠ", "কাঠের", "সোনাঝুরি", "প্লাইবোর্ড",
            "सागवान", "लकड़ी", "सागौन", "टीक", "प्लाईबोर्ड",
        ],
    },
)

# Extra popular suggestion prompts shown when search box is focused & empty
MULTILINGUAL_QUICK_SUGGESTIONS: tuple[dict[str, str], ...] = (
    {"query": "palang", "label": "Bed · পালঙ্ক · पलंग"},
    {"query": "সোফা", "label": "Sofa · সোফা"},
    {"query": "अलमारी", "label": "Almirah · अलमारी"},
    {"query": "gadda", "label": "Mattress · গদি · गद्दा"},
    {"query": "ফ্রিজ", "label": "Fridge · ফ্রিজ"},
    {"query": "pankha", "label": "Fan · পাখা · पंखा"},
)


# ---------------------------------------------------------------------------
# Internal caches & thread safety
# ---------------------------------------------------------------------------

_ALIAS_CACHE_LOCK = threading.Lock()
_ALIAS_CACHE: dict = {"expires_at": 0.0, "concepts": None}
_ALIAS_CACHE_TTL_SECONDS = 60.0

_MODEL_LOCK = threading.Lock()
_EMBEDDING_MODEL_INSTANCE = None
_EMBEDDING_MODEL_NAME_LOADED = ""
_EMBEDDING_UNAVAILABLE_LOGGED = False

_INDEX_CACHE_LOCK = threading.Lock()
_INDEX_CACHE: dict = {"expires_at": 0.0, "rows": None, "matrix": None, "product_ids": None, "model": ""}
_INDEX_CACHE_TTL_SECONDS = 45.0


def invalidate_search_caches() -> None:
    """Clear in-memory alias and vector index caches."""
    with _ALIAS_CACHE_LOCK:
        _ALIAS_CACHE["expires_at"] = 0.0
        _ALIAS_CACHE["concepts"] = None
    with _INDEX_CACHE_LOCK:
        _INDEX_CACHE["expires_at"] = 0.0
        _INDEX_CACHE["rows"] = None
        _INDEX_CACHE["matrix"] = None
        _INDEX_CACHE["product_ids"] = None
        _INDEX_CACHE["model"] = ""


# ---------------------------------------------------------------------------
# Unicode, phonetic & trigram text normalization
# ---------------------------------------------------------------------------

_NON_WORD_RE = re.compile(r"[^\w\u0900-\u097F\u0980-\u09FF]+", re.UNICODE)
_MULTI_SPACE_RE = re.compile(r"\s+")
_ASCII_ONLY_RE = re.compile(r"^[a-z0-9]+$")


def normalize_search_text(text: str | None) -> str:
    """Lowercase, NFC-normalize, and strip noise while preserving EN, HI & BN scripts."""
    if not text:
        return ""
    value = unicodedata.normalize("NFC", str(text)).lower()
    value = _NON_WORD_RE.sub(" ", value)
    return _MULTI_SPACE_RE.sub(" ", value).strip()


def phonetic_key(token: str) -> str:
    """Lightweight Hinglish/Banglish phonetic key for ASCII words.

    Helps match ``palang``/``palank``, ``bichana``/``bichhana``,
    ``almari``/``almira``, ``dinning``/``dining``, ``toshok``/``toshak``, etc.
    Non-ASCII Indic tokens are returned NFC-normalized as-is.
    """
    t = normalize_search_text(token).replace(" ", "")
    if not t:
        return ""
    if not _ASCII_ONLY_RE.match(t):
        return t

    # Order matters: longer digraphs first
    replacements = (
        ("ph", "f"),
        ("bh", "b"),
        ("kh", "k"),
        ("gh", "g"),
        ("dh", "d"),
        ("th", "t"),
        ("chh", "ch"),
        ("sh", "s"),
        ("zh", "j"),
        ("ee", "i"),
        ("oo", "u"),
        ("aa", "a"),
        ("ai", "e"),
        ("au", "o"),
        ("ow", "o"),
        ("w", "v"),
        ("z", "j"),
        ("q", "k"),
        ("nk", "ng"),
        ("nc", "ng"),
        ("ck", "k"),
    )
    for src, dst in replacements:
        t = t.replace(src, dst)
    # Collapse repeated consecutive letters (dinning -> dining, tool -> tol)
    t = re.sub(r"(.)\1+", r"\1", t)
    # Strip trailing silent 'h' (almirah -> almira)
    if len(t) > 3 and t.endswith("h"):
        t = t[:-1]
    return t


def _tokenize(text: str) -> list[str]:
    norm = normalize_search_text(text)
    if not norm:
        return []
    return [tok for tok in norm.split(" ") if tok]


def _char_trigrams(text: str) -> set[str]:
    norm = normalize_search_text(text).replace(" ", "")
    if not norm:
        return set()
    if len(norm) < 3:
        return {norm}
    return {norm[i : i + 3] for i in range(len(norm) - 2)}


def _trigram_similarity(a: str, b: str) -> float:
    ta = _char_trigrams(a)
    tb = _char_trigrams(b)
    if not ta or not tb:
        return 0.0
    inter = len(ta & tb)
    if inter == 0:
        return 0.0
    return inter / len(ta | tb)


# ---------------------------------------------------------------------------
# Concept / Alias loader & matcher
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class ConceptEntry:
    concept_key: str
    display_label_en: str
    display_label_hi: str
    display_label_bn: str
    match_terms: tuple[str, ...]
    aliases: tuple[str, ...]
    normalized_aliases: tuple[str, ...]
    phonetic_aliases: tuple[str, ...]
    product_id: int | None = None

    @property
    def display_label(self) -> str:
        parts = [
            p.strip()
            for p in (self.display_label_en, self.display_label_bn, self.display_label_hi)
            if p and p.strip()
        ]
        return " · ".join(parts) if parts else self.concept_key

    def to_dict(self) -> dict:
        return {
            "key": self.concept_key,
            "label_en": self.display_label_en,
            "label_bn": self.display_label_bn,
            "label_hi": self.display_label_hi,
            "display_label": self.display_label,
        }


def _build_concept_entry(
    *,
    concept_key: str,
    display_label_en: str,
    display_label_hi: str,
    display_label_bn: str,
    match_terms: Sequence[str],
    aliases: Sequence[str],
    product_id: int | None = None,
) -> ConceptEntry:
    clean_match = tuple(dict.fromkeys(normalize_search_text(x) for x in match_terms if normalize_search_text(x)))
    clean_aliases = tuple(dict.fromkeys(str(x).strip() for x in aliases if str(x).strip()))
    norm_aliases = tuple(dict.fromkeys(normalize_search_text(x) for x in clean_aliases if normalize_search_text(x)))
    phon_aliases = tuple(
        dict.fromkeys(
            phonetic_key(x)
            for x in norm_aliases
            if len(x) >= 3 and " " not in x
        )
    )
    return ConceptEntry(
        concept_key=concept_key,
        display_label_en=display_label_en,
        display_label_hi=display_label_hi,
        display_label_bn=display_label_bn,
        match_terms=clean_match,
        aliases=clean_aliases,
        normalized_aliases=norm_aliases,
        phonetic_aliases=phon_aliases,
        product_id=product_id,
    )


def _default_concepts() -> list[ConceptEntry]:
    return [
        _build_concept_entry(
            concept_key=row["concept_key"],
            display_label_en=row["display_label_en"],
            display_label_hi=row["display_label_hi"],
            display_label_bn=row["display_label_bn"],
            match_terms=row["match_terms"],
            aliases=row["aliases"],
        )
        for row in DEFAULT_MULTILINGUAL_CONCEPTS
    ]


def get_active_concepts() -> list[ConceptEntry]:
    """Return active multilingual concepts from DB merged with built-in defaults."""
    now = time.monotonic()
    with _ALIAS_CACHE_LOCK:
        if _ALIAS_CACHE["concepts"] is not None and _ALIAS_CACHE["expires_at"] > now:
            return _ALIAS_CACHE["concepts"]

    by_key: dict[str, ConceptEntry] = {c.concept_key: c for c in _default_concepts()}

    try:
        from products_core.models import ProductSearchAlias

        rows = ProductSearchAlias.objects.filter(is_active=True).order_by("concept_key", "id")
        for row in rows:
            existing = by_key.get(row.concept_key)
            merged_match = list(row.match_terms or [])
            merged_aliases = list(row.aliases or [])
            if existing and not row.product_id:
                merged_match = list(dict.fromkeys([*merged_match, *existing.match_terms]))
                merged_aliases = list(dict.fromkeys([*merged_aliases, *existing.aliases]))
            by_key[row.concept_key] = _build_concept_entry(
                concept_key=row.concept_key,
                display_label_en=row.display_label_en or (existing.display_label_en if existing else ""),
                display_label_hi=row.display_label_hi or (existing.display_label_hi if existing else ""),
                display_label_bn=row.display_label_bn or (existing.display_label_bn if existing else ""),
                match_terms=merged_match,
                aliases=merged_aliases,
                product_id=row.product_id,
            )
    except Exception:
        # DB table may not exist yet (e.g. during initial migrations) — use built-in defaults.
        pass

    concepts = list(by_key.values())
    with _ALIAS_CACHE_LOCK:
        _ALIAS_CACHE["concepts"] = concepts
        _ALIAS_CACHE["expires_at"] = now + _ALIAS_CACHE_TTL_SECONDS
    return concepts


def match_query_concepts(query: str) -> list[tuple[ConceptEntry, float, str]]:
    """Find multilingual concepts matching a user query.

    Returns ``[(ConceptEntry, score, matched_alias), ...]`` sorted best first.
    """
    norm_q = normalize_search_text(query)
    if not norm_q:
        return []

    q_tokens = _tokenize(norm_q)
    q_phon_tokens = {phonetic_key(tok) for tok in q_tokens if len(tok) >= 3}
    concepts = get_active_concepts()
    hits: list[tuple[ConceptEntry, float, str]] = []

    for concept in concepts:
        best_score = 0.0
        best_alias = ""

        # 1. Exact phrase / alias match
        for alias in concept.normalized_aliases:
            if not alias:
                continue
            if norm_q == alias:
                if 1.0 > best_score:
                    best_score = 1.0
                    best_alias = alias
            elif len(norm_q) >= 3 and alias.startswith(norm_q):
                # Prefix match helps live autocomplete ("pala" -> "palang")
                score = 0.88 if len(alias) - len(norm_q) <= 4 else 0.78
                if score > best_score:
                    best_score = score
                    best_alias = alias
            elif len(alias) >= 3 and f" {alias} " in f" {norm_q} ":
                score = 0.90
                if score > best_score:
                    best_score = score
                    best_alias = alias
            elif len(norm_q) >= 4 and len(alias) >= 4 and norm_q in alias:
                score = 0.72
                if score > best_score:
                    best_score = score
                    best_alias = alias

        # 2. Phonetic single-token match (palank <-> palang, bichhana <-> bichana)
        if best_score < 0.85 and q_phon_tokens:
            for p_alias in concept.phonetic_aliases:
                if not p_alias or len(p_alias) < 3:
                    continue
                if p_alias in q_phon_tokens:
                    score = 0.86
                    if score > best_score:
                        best_score = score
                        best_alias = p_alias
                    break

        # 3. Fuzzy typo match on short/medium terms (plang -> palang, frige -> fridge)
        if best_score < 0.70 and len(norm_q) >= 3:
            for tok in q_tokens:
                if len(tok) < 3:
                    continue
                is_ascii = bool(_ASCII_ONLY_RE.match(tok))
                threshold = 0.78 if is_ascii else 0.74
                for alias in concept.normalized_aliases:
                    if " " in alias or abs(len(alias) - len(tok)) > 2 or len(alias) < 3:
                        continue
                    ratio = SequenceMatcher(None, tok, alias).ratio()
                    if ratio >= threshold:
                        score = round(0.75 * ratio, 4)
                        if score > best_score:
                            best_score = score
                            best_alias = alias

        if best_score >= 0.55:
            hits.append((concept, best_score, best_alias))

    hits.sort(key=lambda item: (-item[1], -len(item[0].concept_key)))
    return hits


def expand_product_concepts(product) -> list[ConceptEntry]:
    """Identify all multilingual concepts belonging to a product."""
    category_name = getattr(getattr(product, "category_master", None), "name", "") or getattr(product, "category", "") or ""
    subcategory_name = getattr(getattr(product, "subcategory_master", None), "name", "") or getattr(product, "subcategory", "") or ""
    haystack = normalize_search_text(
        f"{getattr(product, 'name', '')} {category_name} {subcategory_name} {getattr(product, 'description', '')}"
    )
    if not haystack:
        return []
    padded = f" {haystack} "
    matched: list[ConceptEntry] = []

    for concept in get_active_concepts():
        if concept.product_id and concept.product_id == getattr(product, "id", None):
            matched.append(concept)
            continue
        for term in concept.match_terms:
            if not term:
                continue
            if f" {term} " in padded or (len(term) >= 5 and term in haystack):
                matched.append(concept)
                break
    return matched


# ---------------------------------------------------------------------------
# Local free vector embedding engine (fastembed ONNX multilingual-e5-small)
# ---------------------------------------------------------------------------

def vector_search_configured() -> bool:
    return bool(getattr(settings, "PRODUCT_VECTOR_SEARCH_ENABLED", True))


def embedding_model_name() -> str:
    return (getattr(settings, "PRODUCT_EMBEDDING_MODEL", "") or "intfloat/multilingual-e5-small").strip()


def _get_embedding_model():
    """Lazily load local ONNX multilingual embedding model. Returns None if unavailable."""
    global _EMBEDDING_MODEL_INSTANCE, _EMBEDDING_MODEL_NAME_LOADED, _EMBEDDING_UNAVAILABLE_LOGGED

    if not vector_search_configured():
        return None
    if _FastEmbedTextEmbedding is None:
        if not _EMBEDDING_UNAVAILABLE_LOGGED:
            logger.info(
                "product_search: fastembed not installed; running in multilingual alias + fuzzy mode."
            )
            _EMBEDDING_UNAVAILABLE_LOGGED = True
        return None

    target_model = embedding_model_name()
    if _EMBEDDING_MODEL_INSTANCE is not None and _EMBEDDING_MODEL_NAME_LOADED == target_model:
        return _EMBEDDING_MODEL_INSTANCE

    with _MODEL_LOCK:
        if _EMBEDDING_MODEL_INSTANCE is not None and _EMBEDDING_MODEL_NAME_LOADED == target_model:
            return _EMBEDDING_MODEL_INSTANCE
        try:
            kwargs = {"model_name": target_model}
            cache_dir = (getattr(settings, "PRODUCT_EMBEDDING_CACHE_DIR", "") or "").strip()
            if cache_dir:
                kwargs["cache_dir"] = cache_dir
            _EMBEDDING_MODEL_INSTANCE = _FastEmbedTextEmbedding(**kwargs)
            _EMBEDDING_MODEL_NAME_LOADED = target_model
            logger.info("product_search: loaded local multilingual vector model %s", target_model)
            return _EMBEDDING_MODEL_INSTANCE
        except Exception as exc:
            if not _EMBEDDING_UNAVAILABLE_LOGGED:
                logger.warning(
                    "product_search: unable to load local embedding model %s (%s); falling back to alias+fuzzy mode.",
                    target_model,
                    exc,
                )
                _EMBEDDING_UNAVAILABLE_LOGGED = True
            return None


def _normalize_vector(values: Sequence[float]) -> list[float]:
    norm = math.sqrt(sum(float(v) * float(v) for v in values)) or 1.0
    return [float(v) / norm for v in values]


def pack_vector_float32(values: Sequence[float]) -> bytes:
    normalized = _normalize_vector(values)
    if _np is not None:
        return _np.asarray(normalized, dtype=_np.float32).tobytes()
    return struct.pack(f"<{len(normalized)}f", *normalized)


def unpack_vector_float32(raw: bytes | memoryview | None) -> list[float] | None:
    if not raw:
        return None
    buf = bytes(raw)
    if len(buf) % 4 != 0:
        return None
    if _np is not None:
        return _np.frombuffer(buf, dtype=_np.float32).tolist()
    count = len(buf) // 4
    return list(struct.unpack(f"<{count}f", buf))


def embed_texts_local(texts: Sequence[str], *, is_query: bool = False) -> list[list[float]] | None:
    """Compute real normalized multilingual vectors using local ONNX fastembed model."""
    model = _get_embedding_model()
    if model is None or not texts:
        return None
    prefix = "query: " if is_query else "passage: "
    inputs = [f"{prefix}{t.strip()}" for t in texts]
    try:
        raw_vectors = list(model.embed(inputs))
        return [_normalize_vector(vec.tolist() if hasattr(vec, "tolist") else vec) for vec in raw_vectors]
    except Exception as exc:
        logger.warning("product_search: local embedding inference failed (%s)", exc)
        return None


# ---------------------------------------------------------------------------
# Product document builder & indexer
# ---------------------------------------------------------------------------

def _collect_product_attribute_text(product) -> str:
    parts: list[str] = []
    try:
        for pim in product.pim.all():
            if getattr(pim, "description", ""):
                parts.append(pim.description)
            if getattr(pim, "subcategory", None) and getattr(pim.subcategory, "name", ""):
                parts.append(pim.subcategory.name)
            for attr in pim.attributes.all():
                val = getattr(attr, "value_text", "")
                if val:
                    parts.append(str(val))
    except Exception:
        pass
    try:
        pim_var = getattr(product, "pim_variant", None)
        if pim_var is not None:
            for attr in pim_var.attribute_values.all():
                val = getattr(attr, "value_text", "")
                if val:
                    parts.append(str(val))
    except Exception:
        pass
    if isinstance(getattr(product, "base_specs", None), dict):
        for k, v in product.base_specs.items():
            if v:
                parts.append(f"{k} {v}")
    return " ".join(parts)


def build_product_search_document(product) -> tuple[str, str, list[str]]:
    """Return ``(embedding_document, normalized_search_text, concept_keys)`` for a product."""
    category_name = getattr(getattr(product, "category_master", None), "name", "") or getattr(product, "category", "") or ""
    subcategory_name = getattr(getattr(product, "subcategory_master", None), "name", "") or getattr(product, "subcategory", "") or ""
    brand = getattr(product, "brand", "") or ""
    code = getattr(product, "product_code", "") or ""
    sku = getattr(product, "sku", "") or ""
    name = getattr(product, "name", "") or ""
    description = getattr(product, "description", "") or ""
    attr_text = _collect_product_attribute_text(product)

    concepts = expand_product_concepts(product)
    concept_keys = [c.concept_key for c in concepts]
    alias_chunks: list[str] = []
    for c in concepts:
        alias_chunks.append(c.display_label_en)
        alias_chunks.append(c.display_label_bn)
        alias_chunks.append(c.display_label_hi)
        # Keep alias set compact for E5 passage window while preserving all scripts
        alias_chunks.extend(c.aliases[:40])

    embedding_doc = " | ".join(
        p.strip()
        for p in (
            name,
            f"Category: {category_name}" if category_name else "",
            f"Subcategory: {subcategory_name}" if subcategory_name else "",
            f"Brand: {brand}" if brand else "",
            description[:500] if description else "",
            attr_text[:300] if attr_text else "",
            "Aliases: " + ", ".join(dict.fromkeys(a for a in alias_chunks if a)) if alias_chunks else "",
        )
        if p and p.strip()
    )

    search_blob = normalize_search_text(
        " ".join(
            [name, code, sku, brand, category_name, subcategory_name, description, attr_text, *alias_chunks]
        )
    )
    return embedding_doc, search_blob, concept_keys


def index_single_product(product, *, compute_vector: bool = True, force: bool = False) -> dict:
    """Create or update ``ProductSearchIndex`` for a single product."""
    from products_core.models import ProductSearchIndex

    embedding_doc, search_blob, concept_keys = build_product_search_document(product)
    content_hash = hashlib.sha256(embedding_doc.encode("utf-8")).hexdigest()
    target_model = embedding_model_name()

    existing = ProductSearchIndex.objects.filter(product=product).first()
    needs_vector = (
        compute_vector
        and vector_search_configured()
        and (
            force
            or existing is None
            or not existing.embedding_bytes
            or existing.embedding_model != target_model
            or existing.content_hash != content_hash
        )
    )

    embedding_bytes = existing.embedding_bytes if existing else None
    stored_model = existing.embedding_model if existing else ""
    stored_dims = existing.embedding_dimensions if existing else 0
    vector_updated = False

    if needs_vector:
        vectors = embed_texts_local([embedding_doc], is_query=False)
        if vectors:
            vec = vectors[0]
            embedding_bytes = pack_vector_float32(vec)
            stored_model = target_model
            stored_dims = len(vec)
            vector_updated = True

    ProductSearchIndex.objects.update_or_create(
        product=product,
        defaults={
            "search_text": search_blob,
            "concept_keys": concept_keys,
            "embedding_bytes": embedding_bytes,
            "embedding_model": stored_model,
            "embedding_dimensions": stored_dims,
            "content_hash": content_hash,
            "indexed_at": timezone.now(),
        },
    )
    invalidate_search_caches()
    return {
        "product_id": product.id,
        "concepts": concept_keys,
        "vector_updated": vector_updated,
        "has_vector": bool(embedding_bytes),
    }


def seed_default_aliases(*, reset_existing: bool = False) -> dict:
    """Idempotently seed ``ProductSearchAlias`` from ``DEFAULT_MULTILINGUAL_CONCEPTS``.

    Never deletes rows. Existing admin-edited rows are preserved unless
    ``reset_existing=True``.
    """
    from products_core.models import ProductSearchAlias

    created = 0
    updated = 0
    skipped = 0
    for row in DEFAULT_MULTILINGUAL_CONCEPTS:
        obj, was_created = ProductSearchAlias.objects.get_or_create(
            concept_key=row["concept_key"],
            defaults={
                "display_label_en": row["display_label_en"],
                "display_label_bn": row["display_label_bn"],
                "display_label_hi": row["display_label_hi"],
                "match_terms": list(row["match_terms"]),
                "aliases": list(row["aliases"]),
                "is_active": True,
            },
        )
        if was_created:
            created += 1
        elif reset_existing:
            obj.display_label_en = row["display_label_en"]
            obj.display_label_bn = row["display_label_bn"]
            obj.display_label_hi = row["display_label_hi"]
            obj.match_terms = list(row["match_terms"])
            obj.aliases = list(row["aliases"])
            obj.is_active = True
            obj.save()
            updated += 1
        else:
            skipped += 1
    invalidate_search_caches()
    return {"created": created, "updated": updated, "skipped": skipped}


# ---------------------------------------------------------------------------
# In-memory index & vector scoring
# ---------------------------------------------------------------------------

def _load_index_cache() -> dict:
    now = time.monotonic()
    target_model = embedding_model_name()
    with _INDEX_CACHE_LOCK:
        if (
            _INDEX_CACHE["rows"] is not None
            and _INDEX_CACHE["expires_at"] > now
            and _INDEX_CACHE["model"] == target_model
        ):
            return _INDEX_CACHE

    rows_by_product: dict[int, dict] = {}
    vec_ids: list[int] = []
    vec_arrays: list[list[float]] = []

    try:
        from products_core.models import ProductSearchIndex

        qs = ProductSearchIndex.objects.all().values(
            "product_id",
            "search_text",
            "concept_keys",
            "embedding_bytes",
            "embedding_model",
        )
        for row in qs:
            pid = row["product_id"]
            rows_by_product[pid] = {
                "search_text": row["search_text"] or "",
                "concept_keys": set(row["concept_keys"] or []),
            }
            if row["embedding_bytes"] and row["embedding_model"] == target_model:
                vec = unpack_vector_float32(row["embedding_bytes"])
                if vec:
                    vec_ids.append(pid)
                    vec_arrays.append(vec)
    except Exception:
        # Table may not exist yet before migrate — fail softly.
        pass

    matrix = None
    if vec_arrays and _np is not None:
        try:
            dims = len(vec_arrays[0])
            if all(len(v) == dims for v in vec_arrays):
                matrix = _np.asarray(vec_arrays, dtype=_np.float32)
        except Exception:
            matrix = None

    cache_payload = {
        "expires_at": now + _INDEX_CACHE_TTL_SECONDS,
        "rows": rows_by_product,
        "matrix": matrix,
        "raw_vectors": vec_arrays if matrix is None else None,
        "product_ids": vec_ids,
        "model": target_model,
    }
    with _INDEX_CACHE_LOCK:
        _INDEX_CACHE.update(cache_payload)
        return _INDEX_CACHE


def _compute_vector_scores(query: str, candidate_ids: set[int]) -> dict[int, float]:
    if not vector_search_configured() or not candidate_ids:
        return {}
    cache = _load_index_cache()
    product_ids: list[int] = cache.get("product_ids") or []
    if not product_ids:
        return {}

    query_vecs = embed_texts_local([query], is_query=True)
    if not query_vecs:
        return {}
    q_vec = query_vecs[0]

    scores: dict[int, float] = {}
    matrix = cache.get("matrix")
    if matrix is not None and _np is not None and matrix.shape[1] == len(q_vec):
        q_arr = _np.asarray(q_vec, dtype=_np.float32)
        dots = matrix @ q_arr
        for pid, sim in zip(product_ids, dots.tolist()):
            if pid in candidate_ids and sim > 0:
                scores[pid] = float(sim)
        return scores

    raw_vectors = cache.get("raw_vectors") or []
    for pid, vec in zip(product_ids, raw_vectors):
        if pid not in candidate_ids or len(vec) != len(q_vec):
            continue
        sim = sum(a * b for a, b in zip(q_vec, vec))
        if sim > 0:
            scores[pid] = float(sim)
    return scores


def _build_match_hint(raw_query: str, matched_concepts: list[tuple[ConceptEntry, float, str]]) -> str:
    if not matched_concepts:
        return ""
    top_concept = matched_concepts[0][0]
    norm_q = normalize_search_text(raw_query)
    if norm_q == normalize_search_text(top_concept.display_label_en):
        return ""
    return f"Showing {top_concept.display_label} results for '{raw_query.strip()}'"


# ---------------------------------------------------------------------------
# Public hybrid ranking & suggestion APIs
# ---------------------------------------------------------------------------

def rank_product_ids_for_query(
    queryset: QuerySet,
    raw_query: str,
    *,
    min_score: float = 12.0,
) -> tuple[list[int], dict]:
    """Score and rank products in ``queryset`` using multilingual hybrid search.

    Returns ``(ordered_product_ids, search_meta)``.
    Works seamlessly on SQLite and PostgreSQL without pgvector or paid APIs.
    """
    query = (raw_query or "").strip()
    norm_q = normalize_search_text(query)
    if not norm_q:
        return [], {"mode": "none", "matched_concepts": [], "match_hint": "", "expanded_terms": []}

    q_tokens = _tokenize(norm_q)
    q_phon = [phonetic_key(tok) for tok in q_tokens if len(tok) >= 3]
    matched_concepts = match_query_concepts(query)
    concept_score_map = {c.concept_key: score for c, score, _ in matched_concepts}
    expanded_terms: list[str] = []
    for c, _, _ in matched_concepts[:3]:
        expanded_terms.extend(c.match_terms)
    expanded_terms = list(dict.fromkeys(expanded_terms))

    # Materialize lightweight candidate metadata (Subidha catalog is small-to-medium;
    # fast single query avoids N+1 and keeps exact relevance ordering).
    candidates = list(
        queryset.values(
            "id",
            "name",
            "product_code",
            "sku",
            "brand",
            "category",
            "category_master__name",
            "subcategory",
            "subcategory_master__name",
            "description",
        )
    )
    if not candidates:
        return [], {
            "mode": "hybrid_lexical",
            "matched_concepts": [c.to_dict() for c, _, _ in matched_concepts[:4]],
            "match_hint": _build_match_hint(query, matched_concepts),
            "expanded_terms": expanded_terms,
        }

    # Deduplicate rows in case upstream queryset had joins
    unique_candidates: dict[int, dict] = {}
    for row in candidates:
        unique_candidates.setdefault(row["id"], row)

    candidate_ids = set(unique_candidates.keys())
    index_cache = _load_index_cache()
    index_rows: dict[int, dict] = index_cache.get("rows") or {}

    vector_scores = _compute_vector_scores(query, candidate_ids)
    mode = "hybrid_vector" if vector_scores else "hybrid_lexical"

    # E5 multilingual cosine similarity typically clusters in [0.72, 0.96]
    # for relevant vs irrelevant queries — rescale relative to top match.
    max_vec = max(vector_scores.values()) if vector_scores else 0.0

    scored: list[tuple[float, int, str]] = []
    raw_q_lower = query.lower()
    is_code_like = bool("-" in query or "_" in query or re.search(r"\d", query)) and " " not in query

    for pid, row in unique_candidates.items():
        name_raw = row["name"] or ""
        raw_code_lower = (row["product_code"] or "").lower()
        raw_sku_lower = (row["sku"] or "").lower()
        name_norm = normalize_search_text(name_raw)
        code_norm = normalize_search_text(row["product_code"] or "")
        sku_norm = normalize_search_text(row["sku"] or "")
        brand_norm = normalize_search_text(row["brand"] or "")
        cat_norm = normalize_search_text(row["category_master__name"] or row["category"] or "")
        sub_norm = normalize_search_text(row["subcategory_master__name"] or row["subcategory"] or "")
        desc_norm = normalize_search_text(row["description"] or "")

        idx_info = index_rows.get(pid)
        idx_text = idx_info["search_text"] if idx_info else ""
        idx_concepts: set[str] = idx_info["concept_keys"] if idx_info else set()

        score = 0.0
        reason = ""

        # A. Direct code / SKU / exact name matches (highest precision)
        if raw_code_lower and (raw_q_lower == raw_code_lower or raw_q_lower in raw_code_lower):
            score += 95.0 if raw_q_lower == raw_code_lower else 68.0
            reason = reason or "code"
        elif code_norm and not is_code_like and (norm_q == code_norm or norm_q in code_norm):
            score += 95.0 if norm_q == code_norm else 68.0
            reason = reason or "code"
        if raw_sku_lower and (raw_q_lower == raw_sku_lower or raw_q_lower in raw_sku_lower):
            score += 90.0 if raw_q_lower == raw_sku_lower else 62.0
            reason = reason or "sku"
        elif sku_norm and not is_code_like and (norm_q == sku_norm or norm_q in sku_norm):
            score += 90.0 if norm_q == sku_norm else 62.0
            reason = reason or "sku"
        if name_norm == norm_q:
            score += 110.0
            reason = "exact_name"
        elif name_norm.startswith(norm_q):
            score += 78.0
            reason = reason or "name_prefix"
        elif norm_q in name_norm:
            score += 62.0
            reason = reason or "name"
        elif brand_norm and norm_q in brand_norm:
            score += 42.0
            reason = reason or "brand"

        # If the user entered a specific SKU/product code (e.g. "T-RENT" or "T-DRAFT"),
        # avoid false-positive partial token hits like matching "T-EMI" on token "t".
        if is_code_like and score < 50.0:
            continue

        # B. Token matches in core fields (require meaningful tokens >= 2 chars)
        meaningful_q_tokens = [tok for tok in q_tokens if len(tok) >= 2]
        name_tokens = _tokenize(name_norm)
        meta_tokens = set(name_tokens) | set(_tokenize(f"{cat_norm} {sub_norm} {brand_norm}"))
        if meaningful_q_tokens:
            direct_hits = sum(
                1 for tok in meaningful_q_tokens if tok in meta_tokens or (len(tok) >= 3 and tok in name_norm)
            )
            if direct_hits:
                score += (direct_hits / len(meaningful_q_tokens)) * 45.0
                reason = reason or "keyword"

            # Description / indexed multilingual text match
            if idx_text:
                idx_hits = sum(1 for tok in meaningful_q_tokens if tok in idx_text)
                if idx_hits:
                    score += (idx_hits / len(meaningful_q_tokens)) * 28.0
                    reason = reason or "multilingual_alias"
            elif desc_norm:
                desc_hits = sum(1 for tok in meaningful_q_tokens if tok in desc_norm)
                if desc_hits:
                    score += (desc_hits / len(meaningful_q_tokens)) * 18.0
                    reason = reason or "description"

        # C. Multilingual concept / synonym match (EN / HI / BN / Hinglish / Banglish)
        if concept_score_map:
            best_c_score = 0.0
            product_haystack = f" {name_norm} {cat_norm} {sub_norm} {desc_norm} "
            for c, c_score, _ in matched_concepts:
                hit = c.concept_key in idx_concepts
                if not hit:
                    hit = any(
                        (f" {term} " in product_haystack or (len(term) >= 5 and term in product_haystack))
                        for term in c.match_terms
                    )
                if hit:
                    if c.product_id and c.product_id == pid:
                        best_c_score = max(best_c_score, c_score * 1.2)
                    else:
                        best_c_score = max(best_c_score, c_score)
            if best_c_score > 0:
                score += 60.0 * best_c_score
                reason = reason or "concept"

        # D. Phonetic & fuzzy typo matching (dinning <-> dining, palank <-> palang, etc.)
        if q_phon and score < 55.0:
            field_phon = {phonetic_key(t) for t in meta_tokens if len(t) >= 3}
            if any(qp in field_phon for qp in q_phon):
                score += 34.0
                reason = reason or "phonetic"
            elif len(norm_q) >= 3:
                tri_name = _trigram_similarity(norm_q, name_norm)
                tri_sub = _trigram_similarity(norm_q, sub_norm) if sub_norm else 0.0
                best_tri = max(tri_name, tri_sub)
                if best_tri >= 0.30:
                    score += best_tri * 38.0
                    reason = reason or "fuzzy"

        # E. Real local multilingual vector similarity (multilingual-e5-small)
        vec_sim = vector_scores.get(pid, 0.0)
        if vec_sim > 0 and max_vec >= 0.72:
            # Boost items close to top semantic hit; avoid noise from unrelated items
            if vec_sim >= max(0.75, max_vec - 0.10):
                normalized_vec = max(0.0, min(1.0, (vec_sim - 0.70) / 0.25))
                score += normalized_vec * 48.0
                reason = reason or "vector"

        if score >= min_score:
            scored.append((round(score, 4), pid, reason))

    scored.sort(key=lambda item: (-item[0], item[1]))
    ranked_ids = [pid for _, pid, _ in scored]
    meta = {
        "mode": mode,
        "matched_concepts": [c.to_dict() for c, _, _ in matched_concepts[:4]],
        "match_hint": _build_match_hint(query, matched_concepts),
        "expanded_terms": expanded_terms,
        "total_matched": len(ranked_ids),
    }
    return ranked_ids, meta


def apply_hybrid_search(queryset: QuerySet, raw_query: str, *, preserve_order: bool = True) -> tuple[QuerySet, dict]:
    """Filter (and optionally relevance-order) ``queryset`` using multilingual hybrid search."""
    from django.db.models import Case, IntegerField, When

    ranked_ids, meta = rank_product_ids_for_query(queryset, raw_query)
    if not ranked_ids:
        return queryset.none(), meta

    qs = queryset.filter(id__in=ranked_ids)
    if preserve_order:
        order_expr = Case(
            *[When(id=pid, then=pos) for pos, pid in enumerate(ranked_ids)],
            output_field=IntegerField(),
        )
        qs = qs.order_by(order_expr)
    return qs, meta


def build_product_suggestions(queryset: QuerySet, raw_query: str, *, limit: int = 8, request=None) -> dict:
    """Build fast multilingual autocomplete suggestions for any search input."""
    from api.v1.serializers.media import serialize_media_url

    query = (raw_query or "").strip()
    if not query:
        return {
            "query": "",
            "mode": "quick",
            "match_hint": "",
            "concepts": [],
            "suggestions": [],
            "quick_suggestions": list(MULTILINGUAL_QUICK_SUGGESTIONS),
            "products": [],
        }

    ranked_ids, meta = rank_product_ids_for_query(queryset, query)
    top_ids = ranked_ids[: max(1, min(int(limit or 8), 20))]

    products_by_id = {
        p.id: p
        for p in queryset.filter(id__in=top_ids).select_related("category_master", "subcategory_master")
    }

    products_payload: list[dict] = []
    name_suggestions: list[str] = []
    seen_names: set[str] = set()
    top_concept_label = meta["matched_concepts"][0]["display_label"] if meta["matched_concepts"] else ""

    for pid in top_ids:
        product = products_by_id.get(pid)
        if not product:
            continue
        image_url = None
        if getattr(product, "image", None):
            try:
                image_url = serialize_media_url(request, product.image)
            except Exception:
                image_url = None
        if not image_url:
            try:
                pim = product.pim.first()
                if pim and getattr(pim, "image", None):
                    image_url = serialize_media_url(request, pim.image)
            except Exception:
                image_url = None

        category = getattr(getattr(product, "category_master", None), "name", "") or product.category or ""
        subcategory = getattr(getattr(product, "subcategory_master", None), "name", "") or product.subcategory or ""
        norm_name = normalize_search_text(product.name)
        if norm_name and norm_name not in seen_names:
            seen_names.add(norm_name)
            name_suggestions.append(product.name)

        products_payload.append(
            {
                "id": product.id,
                "product_code": product.product_code,
                "name": product.name,
                "category": category,
                "subcategory": subcategory,
                "base_price": str(product.base_price) if product.base_price is not None else "0.00",
                "image": image_url,
                "matched_label": top_concept_label,
            }
        )

    # Also prepend matched concept English labels so users can tap e.g. "Bed"
    concept_suggestions = [
        c["label_en"]
        for c in meta["matched_concepts"][:2]
        if c.get("label_en") and normalize_search_text(c["label_en"]) not in seen_names
    ]

    return {
        "query": query,
        "mode": meta["mode"],
        "match_hint": meta["match_hint"],
        "concepts": meta["matched_concepts"],
        "suggestions": [*concept_suggestions, *name_suggestions][:limit],
        "quick_suggestions": [],
        "products": products_payload,
    }
