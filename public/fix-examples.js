// Example projects for the bug fixer: a source file and its tests.
export const EX = {
  "Binary search": {
    files: {
      "search.py": `def find(xs, x):
    lo, hi = 0, len(xs) - 1
    while lo < hi:
        mid = (lo + hi) // 2
        if xs[mid] == x:
            return mid
        if xs[mid] < x:
            lo = mid + 1
        else:
            hi = mid - 1
    return -1
`,
    },
    test: {
      "test_search.py": `from search import find

def test_middle(): assert find([1, 3, 5, 7, 9], 5) == 2
def test_first(): assert find([1, 3, 5, 7, 9], 1) == 0
def test_last(): assert find([1, 3, 5, 7, 9], 9) == 4
def test_missing(): assert find([1, 3, 5], 4) == -1
def test_single(): assert find([4], 4) == 0
def test_empty(): assert find([], 4) == -1
`,
    },
  },
  "Shopping cart (2 bugs)": {
    files: {
      "cart.py": `def subtotal(items):
    total = 0
    for price, qty in items:
        total += price + qty
    return total

def shipping(amount):
    if amount > 50:
        return 0
    return 5

def checkout(items):
    s = subtotal(items)
    return s + shipping(s)
`,
    },
    test: {
      "test_cart.py": `import pytest
from cart import subtotal, shipping, checkout

@pytest.mark.parametrize('items,want', [([(10, 3)], 30), ([(4, 5), (1, 1)], 21)])
def test_subtotal(items, want): assert subtotal(items) == want
def test_free_at_50(): assert shipping(50) == 0
def test_paid(): assert shipping(49) == 5
def test_free(): assert shipping(51) == 0
def test_checkout(): assert checkout([(25, 2)]) == 50
`,
    },
  },
  "Endless loop": {
    files: {
      "count.py": `def countdown(n):
    out = []
    while n > 0:
        out.append(n)
        n += 1
        if len(out) > 1000: out = []
    return out
`,
    },
    test: {
      "test_count.py": `import unittest
from count import countdown

class T(unittest.TestCase):
    def test_three(self): self.assertEqual(countdown(3), [3, 2, 1])
    def test_zero(self): self.assertEqual(countdown(0), [])
`,
    },
  },
  "Merge intervals (hard)": {
    files: {
      "merge.py": `def merge(xs):
    out = []
    for a, b in xs:
        if out and a < out[-1][1]:
            out[-1][1] = b
        else:
            out.append([a, b])
    return out
`,
    },
    test: {
      "test_merge.py": `from merge import merge
def test_overlap(): assert merge([[1,3],[2,6]]) == [[1,6]]
def test_touch(): assert merge([[1,4],[4,5]]) == [[1,5]]
def test_inside(): assert merge([[1,9],[2,3]]) == [[1,9]]
def test_unsorted(): assert merge([[5,6],[1,2]]) == [[1,2],[5,6]]
`,
    },
  },
  "LRU cache (hard)": {
    files: {
      "lru.py": `class LRU:
    def __init__(self, cap):
        self.cap = cap
        self.data = {}

    def get(self, key):
        return self.data.get(key)

    def put(self, key, value):
        if len(self.data) >= self.cap:
            self.data.popitem()
        self.data[key] = value
`,
    },
    test: {
      "test_lru.py": `from lru import LRU
def test_evict_oldest():
    c = LRU(2); c.put('a', 1); c.put('b', 2); c.put('c', 3)
    assert c.get('a') is None and c.get('b') == 2 and c.get('c') == 3
def test_get_refreshes():
    c = LRU(2); c.put('a', 1); c.put('b', 2); c.get('a'); c.put('c', 3)
    assert c.get('a') == 1 and c.get('b') is None
def test_update_keeps_others():
    c = LRU(2); c.put('a', 1); c.put('b', 2); c.put('b', 5)
    assert c.get('a') == 1 and c.get('b') == 5
`,
    },
  },
  "Calculator (hard)": {
    files: {
      "calc.py": `import re

def calc(s):
    t = re.findall(r'\\d+|[-+*/()]', s)
    value = int(t[0])
    for i in range(1, len(t), 2):
        op, n = t[i], int(t[i + 1])
        if op == '+': value += n
        elif op == '-': value -= n
        elif op == '*': value *= n
        else: value /= n
    return value
`,
    },
    test: {
      "test_calc.py": `from calc import calc
def test_chain(): assert calc('8 - 3 - 2') == 3
def test_precedence(): assert calc('2 + 3 * 4') == 14
def test_parens(): assert calc('(2 + 3) * 4') == 20
def test_negative(): assert calc('-3 + 5') == 2
def test_decimal(): assert calc('1.5 * 2') == 3
`,
    },
  },
  "CSV line (hard)": {
    files: {
      "row.py": `def parse(line):
    out = []
    for part in line.split(','):
        out.append(part.strip('"'))
    return out
`,
    },
    test: {
      "test_row.py": `from row import parse
def test_plain(): assert parse('a,b,c') == ['a', 'b', 'c']
def test_comma(): assert parse('a,"b,c",d') == ['a', 'b,c', 'd']
def test_quote(): assert parse('"say ""hi""",x') == ['say "hi"', 'x']
def test_empty(): assert parse('a,,c') == ['a', '', 'c']
`,
    },
  },
};
