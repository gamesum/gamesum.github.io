"""Builds the Spanish copies of the main AFTERGLO pages, side by side with the
English ones in docs/ (same folder, so every relative path keeps working),
and adds the English/Espanol switch and hreflang tags to both versions."""
import json, os, re, sys
from bs4 import BeautifulSoup, NavigableString
from extract import collect, norm

D = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "docs") + os.sep
SITE = "https://afterglolighting.org/"
PAGES = {  # English file -> Spanish file
    "index.html": "es.html",
    "permanent-lights.html": "luces-permanentes.html",
    "seasonal-lights.html": "luces-navidenas.html",
    "arches.html": "arcos.html",
    "contact.html": "contacto.html",
    "about.html": "nosotros.html",
    "service-areas.html": "zonas-de-servicio.html",
    "gallery.html": "galeria.html",
    "warranty.html": "garantia.html",
}

HERE = os.path.dirname(os.path.abspath(__file__))
tr = json.load(open(os.path.join(HERE, "es.json"), encoding="utf-8"))


def url_of(f):
    return SITE if f == "index.html" else SITE + f


def es_href(h):
    """Point links to translated pages at their Spanish version."""
    m = re.match(r"^(/?)(index\.html|[a-z-]+\.html)?(#.*|\?.*)?$", h or "")
    if not m or h in ("#",) or h.startswith("#"):
        return h
    page = m.group(2) or ("index.html" if m.group(1) == "/" else None)
    if page in PAGES:
        return PAGES[page] + (m.group(3) or "")
    return h


def lang_links(soup, href, label, lang):
    ul = soup.select_one("ul.nav-links")
    if ul and not ul.select_one("a.lang-switch"):
        li = soup.new_tag("li")
        a = soup.new_tag("a", href=href, hreflang=lang, lang=lang, **{"class": "lang-switch"})
        a.string = label
        li.append(a)
        tt = ul.find("button", class_="theme-toggle")
        (tt.find_parent("li").insert_before(li) if tt else ul.append(li))
    mm = soup.select_one("#mobileMenu")
    if mm and not mm.select_one("a.lang-switch"):
        a = soup.new_tag("a", href=href, hreflang=lang, lang=lang, **{"class": "lang-switch"})
        a.string = label
        tt = mm.find(id="mobileThemeToggle")
        (tt.insert_before(a) if tt else mm.append(a))


def alternates(soup, en_file):
    head = soup.head
    for old in head.find_all("link", rel="alternate"):
        if old.get("hreflang"):
            old.decompose()
    for lang, url in (("en", url_of(en_file)), ("es", SITE + PAGES[en_file]), ("x-default", url_of(en_file))):
        head.append(soup.new_tag("link", rel="alternate", hreflang=lang, href=url))
        head.append(NavigableString("\n"))


# Headings split across tags, where the word order changes in Spanish.
FIXUPS = {
    "zonas-de-servicio.html": [("Dónde <span>Instalación</span>", "Dónde <span>instalamos</span>")],
    "luces-permanentes.html": [("Permanentes<br/><span>Iluminación de techo</span>", "Iluminación de techo<br/><span>permanente</span>")],
    # Flag leads from the Spanish form so they get a reply in Spanish.
    "contacto.html": [("message: (emailOk ? message : ['Email as typed: ' + email.slice(0, 160), message].filter(Boolean).join('\\n')).slice(0, 4999),",
                       "message: ['Language: Spanish (sent from the Spanish contact page)', (emailOk ? message : ['Email as typed: ' + email.slice(0, 160), message].filter(Boolean).join('\\n'))].filter(Boolean).join('\\n').slice(0, 4999),")],
    "arcos.html": [("Arcos LED personalizados<br/>&amp; <span>Decoraciones de jardín</span>", "Arcos LED personalizados<br/>y <span>decoraciones de jardín</span>")],
}
missing = {}
for en_file, es_file in PAGES.items():
    raw = open(D + en_file, encoding="utf-8").read()

    # English page: add the switch and hreflang by plain text insertion, so
    # the rest of the file stays byte for byte as it was.
    if 'class="lang-switch"' not in raw:
        e = raw
        li = f'<li><a href="{es_file}" hreflang="es" lang="es" class="lang-switch">Español</a></li>\n          '
        e = e.replace('<li><button type="button" class="theme-toggle"', li + '<li><button type="button" class="theme-toggle"', 1)
        e = e.replace('<button type="button" class="mobile-theme-toggle"', f'<a href="{es_file}" hreflang="es" lang="es" class="lang-switch">Español</a>\n      <button type="button" class="mobile-theme-toggle"', 1)
        alt = "".join(f'  <link rel="alternate" hreflang="{l}" href="{u}" />\n' for l, u in (("en", url_of(en_file)), ("es", SITE + es_file), ("x-default", url_of(en_file))))
        e = e.replace("</head>", alt + "</head>", 1)
        open(D + en_file, "w", encoding="utf-8", newline="").write(e)
        if e.count("lang-switch") < 2: print("WARN switch not placed in", en_file, e.count("lang-switch"))

    # Spanish page.
    s = BeautifulSoup(raw, "html.parser")
    for a in s.select("a.lang-switch"):
        (a.parent.decompose() if a.parent.name == "li" else a.decompose())
    for kind, obj, attr, x in list(collect(s)):
        t = tr.get(x)
        if t is None:
            missing.setdefault(x, en_file)
            continue
        if kind == "text":
            lead = obj[: len(obj) - len(obj.lstrip())]
            trail = obj[len(obj.rstrip()):]
            obj.replace_with(NavigableString(lead + t + trail))
        else:
            obj[attr] = t
    if s.title and s.title.string:
        s.title.string = tr.get(norm(s.title.string), s.title.string)
    s.html["lang"] = "es"
    for a in s.find_all("a", href=True):
        a["href"] = es_href(a["href"])
    canon = s.find("link", rel="canonical")
    if canon:
        canon["href"] = SITE + es_file
    og = s.find("meta", property="og:url")
    if og:
        og["content"] = SITE + es_file
    loc = s.new_tag("meta", property="og:locale", content="es_US")
    s.head.append(loc)
    lang_links(s, en_file if en_file != "index.html" else "/", "English", "en")
    alternates(s, en_file)
    out = str(s)
    # Script redirects to the English contact page go to the Spanish one.
    out = out.replace("window.location.href = 'contact.html'", "window.location.href = 'contacto.html'")
    for a, c in FIXUPS.get(es_file, []):
        if a not in out: print("FIXUP MISS", es_file, a)
        out = out.replace(a, c)
    open(D + es_file, "w", encoding="utf-8", newline="").write(out)
    print("built", es_file)

print("untranslated:", len(missing), "(names, cities and brands stay in English; add new copy to es.json)")
for k, v in list(missing.items())[:80]:
    print("  ", v, "|", k[:90])
