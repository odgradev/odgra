export const FIX = {
  search: {
    files: {
      "search.py":
        "def find(xs, x):\n    lo, hi = 0, len(xs) - 1\n    while lo < hi:\n        mid = (lo + hi) // 2\n        if xs[mid] == x:\n            return mid\n        if xs[mid] < x:\n            lo = mid + 1\n        else:\n            hi = mid - 1\n    return -1\n",
    },
    test: {
      "test_search.py":
        "from search import find\n\ndef test_middle(): assert find([1, 3, 5, 7, 9], 5) == 2\ndef test_first(): assert find([1, 3, 5, 7, 9], 1) == 0\ndef test_last(): assert find([1, 3, 5, 7, 9], 9) == 4\ndef test_missing(): assert find([1, 3, 5], 4) == -1\ndef test_single(): assert find([4], 4) == 0\ndef test_empty(): assert find([], 4) == -1\n",
    },
  },
  cart: {
    files: {
      "cart.py":
        "def subtotal(items):\n    total = 0\n    for price, qty in items:\n        total += price + qty\n    return total\n\ndef shipping(amount):\n    if amount > 50:\n        return 0\n    return 5\n\ndef checkout(items):\n    s = subtotal(items)\n    return s + shipping(s)\n",
    },
    test: {
      "test_cart.py":
        "import pytest\nfrom cart import subtotal, shipping, checkout\n\n@pytest.mark.parametrize('items,want', [([(10, 3)], 30), ([(4, 5), (1, 1)], 21)])\ndef test_subtotal(items, want): assert subtotal(items) == want\ndef test_free_at_50(): assert shipping(50) == 0\ndef test_paid(): assert shipping(49) == 5\ndef test_free(): assert shipping(51) == 0\ndef test_checkout(): assert checkout([(25, 2)]) == 50\n",
    },
  },
  loop: {
    files: {
      "count.py":
        "def countdown(n):\n    out = []\n    while n > 0:\n        out.append(n)\n        n += 1\n        if len(out) > 1000: out = []\n    return out\n",
    },
    test: {
      "test_count.py":
        "import unittest\nfrom count import countdown\n\nclass T(unittest.TestCase):\n    def test_three(self): self.assertEqual(countdown(3), [3, 2, 1])\n    def test_zero(self): self.assertEqual(countdown(0), [])\n",
    },
  },
};
