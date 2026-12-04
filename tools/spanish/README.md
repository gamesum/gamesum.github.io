# Spanish pages

`docs/es.html`, `luces-permanentes.html`, `luces-navidenas.html`, `arcos.html`,
`contacto.html`, `nosotros.html`, `zonas-de-servicio.html`, `galeria.html` and
`garantia.html` are generated from the English pages. Don't edit them by hand.

After changing an English page:

    pip install beautifulsoup4
    python tools/spanish/build_es.py

It lists any English text it has no translation for. Add each one to
`es.json` (English text -> Spanish), then run it again. Names, cities and
brand words are fine to leave in English. Text written by page scripts
(form errors, the reviews panel) is not translated.
