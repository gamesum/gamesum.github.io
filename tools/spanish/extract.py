import sys, json, re
from bs4 import BeautifulSoup, Comment

import os
D = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "docs") + os.sep
SKIP = {"script", "style", "noscript", "svg", "code", "pre"}
ATTRS = ["alt", "title", "placeholder", "aria-label", "content"]
META_NAMES = ("description", "twitter:title", "twitter:description")
META_PROPS = ("og:title", "og:description", "og:image:alt")


def norm(x):
    return " ".join(x.split())


def translatable(x):
    return len(x) >= 2 and re.search(r"[A-Za-z]{2}", x)


def collect(soup):
    """Yield (kind, obj, attr, text) for every piece of visible English text."""
    for t in soup.find_all(string=True):
        if isinstance(t, Comment) or t.parent is None:
            continue
        if t.parent.name in SKIP or any(a.name in SKIP for a in t.parents):
            continue
        x = norm(t)
        if translatable(x):
            yield ("text", t, None, x)
    for el in soup.find_all(True):
        if el.name in SKIP:
            continue
        for a in ATTRS:
            v = el.get(a)
            if not v or not isinstance(v, str):
                continue
            if a == "content" and el.get("name") not in META_NAMES and el.get("property") not in META_PROPS:
                continue
            x = norm(v)
            if translatable(x):
                yield ("attr", el, a, x)


if __name__ == "__main__":
    pages = sys.argv[1:]
    strings = {}
    for p in pages:
        s = BeautifulSoup(open(D + p, encoding="utf-8").read(), "html.parser")
        for _, _, _, x in collect(s):
            strings.setdefault(x, set()).add(p)
    print(len(strings), "strings,", sum(len(k.split()) for k in strings), "words")
    json.dump(sorted(strings), open("strings_en.json", "w", encoding="utf-8"), ensure_ascii=False, indent=0)
