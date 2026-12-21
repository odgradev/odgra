// Tasks with a plausible but buggy solution and a correct one.
export const CHECK = {
  slug: {
    task: "slugify(title) turns a title into a URL slug: lowercase ASCII letters and digits only; every run of other characters becomes a single hyphen; no hyphen at the start or end.",
    bad: `def slugify(title: str) -> str:\n    out = ""\n    for ch in title.lower():\n        if ch.isascii() and ch.isalnum():\n            out += ch\n        elif not out.endswith("-"):\n            out += "-"\n    return out.rstrip("-")\n`,
    good: `import re\n\ndef slugify(title: str) -> str:\n    return re.sub(r"[^A-Za-z0-9]+", "-", title).strip("-").lower()\n`,
  },
  intervals: {
    task: "merge(intervals) takes a list of [start, end] pairs with start <= end in any order and returns the merged list sorted by start. Intervals that touch or overlap are joined.",
    bad: `def merge(intervals: list) -> list:\n    out = []\n    for start, end in sorted(intervals):\n        if out and start <= out[-1][1]:\n            out[-1][1] = end\n        else:\n            out.append([start, end])\n    return out\n`,
    good: `def merge(intervals: list) -> list:\n    out = []\n    for start, end in sorted(intervals):\n        if out and start <= out[-1][1]:\n            out[-1][1] = max(end, out[-1][1])\n        else:\n            out.append([start, end])\n    return out\n`,
  },
  median: {
    task: "median(values) returns the median of a non-empty list of numbers. For an even count it is the mean of the two middle values.",
    bad: `def median(values: list) -> float:\n    values.sort()\n    n = len(values)\n    if n % 2:\n        return values[n // 2]\n    return (values[n // 2 - 1] + values[n // 2]) / 2\n`,
    good: `def median(values: list) -> float:\n    v = sorted(values)\n    n = len(v)\n    if n % 2:\n        return v[n // 2]\n    return (v[n // 2 - 1] + v[n // 2]) / 2\n`,
  },
  calendar: {
    task: "days_in_month(year, month) returns how many days the month has in the Gregorian calendar. month is 1 to 12 and year is 1 or more.",
    bad: `def days_in_month(year: int, month: int) -> int:\n    if month == 2:\n        return 29 if year % 4 == 0 else 28\n    return 30 if month in (4, 6, 9, 11) else 31\n`,
    good: `def days_in_month(year: int, month: int) -> int:\n    if month == 2:\n        leap = year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)\n        return 29 if leap else 28\n    return 30 if month in (4, 6, 9, 11) else 31\n`,
  },
  totals: {
    task: "totals(orders) takes a list of (customer, amount) pairs and returns a dict from customer to the sum of that customer's amounts.",
    bad: `def totals(orders: list, result: dict = {}) -> dict:\n    for customer, amount in orders:\n        result[customer] = result.get(customer, 0) + amount\n    return result\n`,
    good: `def totals(orders: list, result: dict | None = None) -> dict:\n    result = dict(result or {})\n    for customer, amount in orders:\n        result[customer] = result.get(customer, 0) + amount\n    return result\n`,
  },
  roman: {
    task: "to_roman(n) returns the standard Roman numeral for an integer from 1 to 3999.",
    bad: `def to_roman(n: int) -> str:\n    table = [(1000, "M"), (900, "CM"), (500, "D"), (400, "CD"), (100, "C"), (90, "XC"), (50, "L"), (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I")]\n    out = ""\n    for value, mark in table:\n        while n >= value:\n            out += mark\n            n -= value\n    return out\n`,
    good: `def to_roman(n: int) -> str:\n    table = [(1000, "M"), (900, "CM"), (500, "D"), (400, "CD"), (100, "C"), (90, "XC"), (50, "L"), (40, "XL"), (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I")]\n    out = ""\n    for value, mark in table:\n        while n >= value:\n            out += mark\n            n -= value\n    return out\n`,
  },
  topk: {
    task: "top_words(words, k) returns the k most frequent words, most frequent first. Words with the same count are ordered alphabetically.",
    bad: `from collections import Counter\n\ndef top_words(words: list, k: int) -> list:\n    return [w for w, _ in Counter(words).most_common(k)]\n`,
    good: `from collections import Counter\n\ndef top_words(words: list, k: int) -> list:\n    c = Counter(words)\n    return sorted(c, key=lambda w: (-c[w], w))[:k]\n`,
  },
  bill: {
    task: "split_bill(cents, people) splits a whole number of cents between people (1 or more) and returns a list of whole cents that adds up exactly to the total. Shares differ by at most one cent and the larger shares come first.",
    bad: `def split_bill(cents: int, people: int) -> list:\n    share = round(cents / people)\n    out = [share] * people\n    out[0] += cents - share * people\n    return out\n`,
    good: `def split_bill(cents: int, people: int) -> list:\n    share, rest = divmod(cents, people)\n    return [share + (i < rest) for i in range(people)]\n`,
  },
  version: {
    task: "compare(a, b) compares two dotted version numbers such as '1.10.2' numerically and returns -1, 0 or 1. Missing parts count as zero, so '1' equals '1.0'.",
    bad: `def compare(a: str, b: str) -> int:\n    x = [int(p) for p in a.split(".")]\n    y = [int(p) for p in b.split(".")]\n    return (x > y) - (x < y)\n`,
    good: `from itertools import zip_longest\n\ndef compare(a: str, b: str) -> int:\n    for x, y in zip_longest(a.split("."), b.split("."), fillvalue="0"):\n        if int(x) != int(y):\n            return 1 if int(x) > int(y) else -1\n    return 0\n`,
  },
  unique: {
    task: "longest_unique(text) returns the length of the longest substring of text that has no repeated character.",
    bad: `def longest_unique(text: str) -> int:\n    seen, start, best = {}, 0, 0\n    for i, ch in enumerate(text):\n        if ch in seen:\n            start = seen[ch] + 1\n        seen[ch] = i\n        best = max(best, i - start + 1)\n    return best\n`,
    good: `def longest_unique(text: str) -> int:\n    seen, start, best = {}, 0, 0\n    for i, ch in enumerate(text):\n        if ch in seen:\n            start = max(start, seen[ch] + 1)\n        seen[ch] = i\n        best = max(best, i - start + 1)\n    return best\n`,
  },
};
// A second set, written after the input generator was fixed, to make sure the first result was not luck.
export const CHECK2 = {
  moving: {
    task: "moving_average(values, window) returns the list of averages of every full window of consecutive values, left to right. If there are fewer values than window, return an empty list. window is 1 or more.",
    bad: `def moving_average(values: list, window: int) -> list:\n    return [sum(values[i:i + window]) / window for i in range(len(values) - window)]\n`,
    good: `def moving_average(values: list, window: int) -> list:\n    return [sum(values[i:i + window]) / window for i in range(len(values) - window + 1)]\n`,
  },
  insert: {
    task: "insert_position(items, x) takes an ascending list and returns the leftmost index where x can be inserted so the list stays sorted.",
    bad: `def insert_position(items: list, x: int) -> int:\n    lo, hi = 0, len(items)\n    while lo < hi:\n        mid = (lo + hi) // 2\n        if items[mid] <= x:\n            lo = mid + 1\n        else:\n            hi = mid\n    return lo\n`,
    good: `def insert_position(items: list, x: int) -> int:\n    lo, hi = 0, len(items)\n    while lo < hi:\n        mid = (lo + hi) // 2\n        if items[mid] < x:\n            lo = mid + 1\n        else:\n            hi = mid\n    return lo\n`,
  },
  duration: {
    task: "seconds(text) converts a duration such as '1h30m', '45s' or '2h5s' to a number of seconds. The parts h, m and s are each optional and appear in that order; every number is a whole number with one or more digits.",
    bad: `import re\n\ndef seconds(text: str) -> int:\n    unit = {"h": 3600, "m": 60, "s": 1}\n    return sum(int(n) * unit[u] for n, u in re.findall(r"(\\d)([hms])", text))\n`,
    good: `import re\n\ndef seconds(text: str) -> int:\n    unit = {"h": 3600, "m": 60, "s": 1}\n    return sum(int(n) * unit[u] for n, u in re.findall(r"(\\d+)([hms])", text))\n`,
  },
  shipping: {
    task: "shipping(weight_kg, total) returns the shipping price in dollars as a whole number. It is free when total is 50 or more. Otherwise up to 1 kg costs 5, up to 5 kg costs 9, and above 5 kg it costs 9 plus 1 for every started kilogram over 5.",
    bad: `def shipping(weight_kg: float, total: float) -> int:\n    if total >= 50:\n        return 0\n    if weight_kg <= 1:\n        return 5\n    if weight_kg <= 5:\n        return 9\n    return 9 + int(weight_kg - 5)\n`,
    good: `import math\n\ndef shipping(weight_kg: float, total: float) -> int:\n    if total >= 50:\n        return 0\n    if weight_kg <= 1:\n        return 5\n    if weight_kg <= 5:\n        return 9\n    return 9 + math.ceil(weight_kg - 5)\n`,
  },
  rle: {
    task: "encode(text) returns the run-length encoding of text: each run of one repeated character becomes the character followed by the run length, so 'aaab' gives 'a3b1'. An empty text gives an empty string.",
    bad: `def encode(text: str) -> str:\n    out, run = "", 1\n    for i in range(1, len(text)):\n        if text[i] == text[i - 1]:\n            run += 1\n        else:\n            out += text[i - 1] + str(run)\n            run = 1\n    return out\n`,
    good: `from itertools import groupby\n\ndef encode(text: str) -> str:\n    return "".join(c + str(len(list(g))) for c, g in groupby(text))\n`,
  },
  rank: {
    task: "ranks(scores) returns the rank of every score in the original order. The highest score has rank 1. Equal scores share a rank and the next rank is skipped accordingly, as in 1, 2, 2, 4.",
    bad: `def ranks(scores: list) -> list:\n    order = sorted(set(scores), reverse=True)\n    return [order.index(s) + 1 for s in scores]\n`,
    good: `def ranks(scores: list) -> list:\n    order = sorted(scores, reverse=True)\n    return [order.index(s) + 1 for s in scores]\n`,
  },
  flatten: {
    task: "flatten(items) takes a list that may contain lists nested to any depth and returns one flat list with all the non-list values in order.",
    bad: `def flatten(items: list) -> list:\n    out = []\n    for x in items:\n        if isinstance(x, list):\n            out.extend(x)\n        else:\n            out.append(x)\n    return out\n`,
    good: `def flatten(items: list) -> list:\n    out = []\n    for x in items:\n        if isinstance(x, list):\n            out.extend(flatten(x))\n        else:\n            out.append(x)\n    return out\n`,
  },
  palindrome: {
    task: "is_palindrome(text) returns True if text reads the same in both directions when upper and lower case are treated as equal and everything except letters and digits is ignored.",
    bad: `def is_palindrome(text: str) -> bool:\n    t = text.lower().replace(" ", "")\n    return t == t[::-1]\n`,
    good: `def is_palindrome(text: str) -> bool:\n    t = [c for c in text.lower() if c.isalnum()]\n    return t == t[::-1]\n`,
  },
};
