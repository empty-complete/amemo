"""Набор карточек документов для тестов литературы (lit-13 и следующие части): любые виды документов, также
карточка, о которой известно только имя файла. Карточки пишутся обычной дорогой (check.submit) пачками."""
from amemo import check
from amemo.check import Proposal

PERSON = "person:ann"

# по одной карточке каждого рода: о книге известно много, о письме и о скане — почти ничего
SAMPLES = {
    "article": {"type": "article-journal", "title": "Ветровая нагрузка на фасад", "container-title": "Вестник",
                "issued": {"date-parts": [[2019]]}, "DOI": "10.1234/wind.2019.7", "language": "ru"},
    "book": {"type": "book", "title": "Метеостанции", "publisher": "Стройиздат", "issued": {"date-parts": [[1985]]},
             "ISBN": "5-274-00091-5", "language": "ru"},
    "standard": {"type": "standard", "number": "СП 20.13330.2016", "title": "Нагрузки и воздействия",
                 "language": "ru"},
    "old_standard": {"type": "standard", "number": "СНиП 2.01.07-85*", "title": "Нагрузки и воздействия",
                     "language": "ru"},
    "report": {"type": "report", "title": "Отчёт об испытаниях кронштейнов", "authority": "ЦНИИСК",
               "language": "ru"},
    "catalogue": {"type": "pamphlet", "title": "Каталог анкеров 2024", "note": "изготовлено по ГОСТ 30698-2014",
                  "language": "ru"},
    "letter": {"type": "personal_communication", "title": "Письмо о сроках поставки", "language": "ru"},
    "unknown": {"type": "document", "language": "ru"},
}


def body(label: str, bib: dict, ref: str = "@c", **fields) -> dict:
    """Тело карточки: запись вида document с блоком bib; название ставит служба (cards.label)."""
    return {"ref": ref, "kind": "document", "label": {"ru": label}, "bib": bib, **fields}


def write(kb, store, docs, bodies: list[dict], *, agent: str = PERSON, batch: int = 250, **kw) -> list[dict]:
    """Записать карточки пачками по batch; каждая пачка должна пройти, ответ — записи всех пачек."""
    out = []
    for start in range(0, len(bodies), batch):
        part = [Proposal("atom", b) for b in bodies[start:start + batch]]
        result = check.submit(kb, store, docs, part, agent=agent, **kw)
        assert result.state == "approved", result.report["issues"]
        out += result.records
    return out


def many(n: int) -> list[dict]:
    """n разных карточек: по кругу всех родов SAMPLES, у каждой свой номер в названии и свой DOI у статей."""
    kinds = list(SAMPLES)
    bodies = []
    for i in range(n):
        bib = dict(SAMPLES[kinds[i % len(kinds)]])
        if bib.get("title"):
            bib["title"] = f"{bib['title']} {i}"
        if bib.get("DOI"):
            bib["DOI"] = f"10.1234/wind.{i}"
        if bib.get("number"):
            bib["number"] = f"{bib['number']}-{i}"
        bib.pop("ISBN", None)
        bodies.append(body(f"Карточка {i}", bib, ref=f"@c{i}"))
    return bodies
