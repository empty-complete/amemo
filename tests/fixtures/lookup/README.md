# Recorded answers for «В сети» (lit-28)

Recorded on 2026-12-26 with the client name `amemo/0.1.0a19`, no e-mail, for well known public works only; long
lists (references, licences, links, counters) were cut out by hand, the rest is as the services answered:

- `doi_200.json` — doi.org, `Accept: application/vnd.citationstyles.csl+json`, DOI 10.1038/nature14539.
- `doi_retracted.json` — the same for 10.1016/S0140-6736(97)11096-0: its `updated-by` holds a retraction.
- `crossref_search.json` — api.crossref.org/works?query.bibliographic=Deep+learning+LeCun&rows=3.
- `arxiv_200.xml`, `arxiv_none.xml` — export.arxiv.org/api/query?id_list=1706.03762 and an id without a paper.
- `openlibrary_200.json` — openlibrary.org/api/books?bibkeys=ISBN:9780262035613&format=json&jscmd=data.

Made by hand from the documentation of the services (no body is needed): the answers 204, 404, 406, 429 and the
time-out (tests/test_lookup_adapters.py), `openlibrary_none.json` (an empty object: no book) and
`retraction_watch.csv` — three invented rows under the column headings of the Retraction Watch list
(gitlab.com/crossref/retraction-watch-data, README). No copy of the real list is kept in the repository.
