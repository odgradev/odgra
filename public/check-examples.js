// Example tasks for the code checker. Every program here has a bug that is easy to miss.
export const EX = {
  "URL slug": {
    task: "slugify(title) turns a title into a URL slug: lowercase ASCII letters and digits only; every run of other characters becomes a single hyphen; no hyphen at the start or end.",
    code: `def slugify(title: str) -> str:
    out = ""
    for ch in title.lower():
        if ch.isascii() and ch.isalnum():
            out += ch
        elif not out.endswith("-"):
            out += "-"
    return out.rstrip("-")
`,
  },
  "Leap years": {
    task: "days_in_month(year, month) returns how many days the month has in the Gregorian calendar. month is 1 to 12 and year is 1 or more.",
    code: `def days_in_month(year: int, month: int) -> int:
    if month == 2:
        return 29 if year % 4 == 0 else 28
    return 30 if month in (4, 6, 9, 11) else 31
`,
  },
  "Split a bill": {
    task: "split_bill(cents, people) splits a whole number of cents between people (1 or more) and returns a list of whole cents that adds up exactly to the total. Shares differ by at most one cent and the larger shares come first.",
    code: `def split_bill(cents: int, people: int) -> list:
    share = round(cents / people)
    out = [share] * people
    out[0] += cents - share * people
    return out
`,
  },
  Median: {
    task: "median(values) returns the median of a non-empty list of numbers. For an even count it is the mean of the two middle values.",
    code: `def median(values: list) -> float:
    values.sort()
    n = len(values)
    if n % 2:
        return values[n // 2]
    return (values[n // 2 - 1] + values[n // 2]) / 2
`,
  },
  Ranking: {
    task: "ranks(scores) returns the rank of every score in the original order. The highest score has rank 1. Equal scores share a rank and the next rank is skipped accordingly, as in 1, 2, 2, 4.",
    code: `def ranks(scores: list) -> list:
    order = sorted(set(scores), reverse=True)
    return [order.index(s) + 1 for s in scores]
`,
  },
  "Longest substring": {
    task: "longest_unique(text) returns the length of the longest substring of text that has no repeated character.",
    code: `def longest_unique(text: str) -> int:
    seen, start, best = {}, 0, 0
    for i, ch in enumerate(text):
        if ch in seen:
            start = seen[ch] + 1
        seen[ch] = i
        best = max(best, i - start + 1)
    return best
`,
  },
};
