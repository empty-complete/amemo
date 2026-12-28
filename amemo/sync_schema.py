"""Что из состояния базы синхронизируется (план 2026-12-14-amemo-crystal-sync, раздел (c)).

TABLES — каждая таблица схемы: synced (документ amem.sync/1), derived (строится локально из синхронизированного),
local (никогда не покидает устройство), server (только на сервере команды). COLUMNS — у синхронизируемых таблиц
каждая колонка: synced, derived или local. tests/test_sync_tables.py сверяет оба словаря со схемой после всех
миграций: новая таблица или колонка без решения — ошибка теста, а не молчаливая потеря при обмене.
"""
from __future__ import annotations

SYNCED, DERIVED, LOCAL, SERVER = "synced", "derived", "local", "server"

TABLES: dict[str, tuple[str, str | None]] = {
    "ontology_snapshot": (SYNCED, "state.ontology"), "ontology_code": (DERIVED, None),
    "ontology_reference": (DERIVED, None),
    "crystal_ontology": (SYNCED, "state.ontology"), "revision_ontology": (SYNCED, "revision.ontology"),
    "ontology_history": (LOCAL, None), "ontology_preview": (LOCAL, None),
    "atom": (SYNCED, "record"), "atom_revision": (SYNCED, "revision"), "source": (SYNCED, "revision.sources"),
    "catalyst_credit": (SYNCED, "revision.credit"),
    "revision_verbatim": (SYNCED, "revision.verbatim"), "link": (SYNCED, "link"),
    "status_log": (SYNCED, "record.status_log"), "folder_log": (SYNCED, "record.folder_log"),
    "folder": (SYNCED, "folder"), "changeset": (SYNCED, "changeset"), "person": (SYNCED, "person"),
    "review_item": (SYNCED, "review"), "verification": (SYNCED, "review.verification"),
    "object": (SYNCED, "object"), "object_version": (SYNCED, "object.versions"),
    # список видов кристалла — поле kinds ответа GET /sync/state (план 2026-12-14-amemo-team-work, решение c)
    "crystal_kinds": (SYNCED, "state.kinds"),
    # keys of people and computers and the signatures of revisions (0061, net-5): the field keys of a person and the
    # signatures of a revision; the person's other uids and what was written here stay on this computer
    "key_public": (SYNCED, "person.keys"), "person_key": (SYNCED, "person.keys"),
    "computer_key": (SYNCED, "person.keys"), "revision_signature": (SYNCED, "revision.signatures"),
    "person_was": (LOCAL, None), "written_here": (LOCAL, None),
    # people (0064, net-4): cards travel by their own addresses (/api/v1/people/cards), not in the exchange documents;
    # what this person decided about others never leaves the computer, and what each server holds stays here too
    "people_card": (LOCAL, None), "people_note": (LOCAL, None), "people_there": (LOCAL, None),
    # выводятся локально
    "atom_about": (DERIVED, None), "atom_derived": (DERIVED, None), "atom_property": (DERIVED, None),
    "edition": (DERIVED, None), "agent": (DERIVED, None), "search_document": (DERIVED, None),
    "search_code": (DERIVED, None), "embedding": (DERIVED, None), "embedding_model": (LOCAL, None),
    "object_text": (LOCAL, None), "object_status": (LOCAL, None), "task": (LOCAL, None),
    "record_name": (DERIVED, None),
    # своё устройство
    "object_path": (LOCAL, None), "crystal": (LOCAL, None), "crystal_log": (LOCAL, None),
    "import_history": (LOCAL, None), "retrieval": (LOCAL, None), "retrieval_item": (LOCAL, None),
    "atom_use": (LOCAL, None), "submit_receipt": (LOCAL, None), "concept": (LOCAL, None), "template": (LOCAL, None),
    "template_active": (LOCAL, None), "pack": (LOCAL, None), "kind_alias": (LOCAL, None), "kind_pin": (LOCAL, None),
    "kind_event": (LOCAL, None), "derived_op": (LOCAL, None), "derived_part": (LOCAL, None),
    "molecule": (LOCAL, None), "molecule_member": (LOCAL, None), "molecule_event": (LOCAL, None),
    "enrich_proposal": (LOCAL, None), "enrich_review": (LOCAL, None), "link_run": (LOCAL, None),
    "link_proposal": (LOCAL, None), "link_review": (LOCAL, None), "link_veto": (LOCAL, None),
    "maintenance_state": (LOCAL, None), "maintenance_run": (LOCAL, None), "run_credential": (LOCAL, None),
    "keeper_account": (LOCAL, None), "own_model": (LOCAL, None),
    "agent_chat_turn": (LOCAL, None), "agent_chat_thread": (LOCAL, None),
    "activity": (LOCAL, None),
    "catalyst_team": (LOCAL, None), "catalyst_team_commit": (LOCAL, None),
    "catalyst_role_state": (LOCAL, None), "catalyst_team_preview": (LOCAL, None),
    "catalyst_policy": (LOCAL, None), "catalyst_policy_epoch": (LOCAL, None),
    "crystal_right": (LOCAL, None),                       # what agents may do here: of this computer, never sent
    "note_read": (LOCAL, None), "note_mark": (LOCAL, None), "name_word": (LOCAL, None),     # his reading of the notes
    "catalyst_run_scope": (LOCAL, None),
    "catalyst_app_lease": (LOCAL, None),
    "catalyst_report": (LOCAL, None), "catalyst_snapshot_item": (LOCAL, None),
    "catalyst_revision_topic": (LOCAL, None), "catalyst_revision_unit": (LOCAL, None), "catalyst_report_dependency": (LOCAL, None),
    "catalyst_finding": (LOCAL, None),
    "catalyst_research_offer": (LOCAL, None), "catalyst_browser_policy": (LOCAL, None),
    "catalyst_research_grant": (LOCAL, None), "document_preference": (LOCAL, None), "document_attachment": (LOCAL, None),
    "catalyst_turn_job": (LOCAL, None), "catalyst_text_proposal": (LOCAL, None),
    "catalyst_job": (LOCAL, None), "catalyst_request": (LOCAL, None), "catalyst_step": (LOCAL, None),
    "catalyst_decision": (LOCAL, None), "catalyst_usage": (LOCAL, None), "catalyst_settings": (LOCAL, None),
    # what Catalyst's work costs and what it has to say (0091): this computer only, never sent; the notices are part of
    # the backup, the runs and the readings are not (backup.NO_DATA)
    "model_run": (LOCAL, None), "limit_reading": (LOCAL, None), "catalyst_notice": (LOCAL, None),
    # доступ из облачных чатов (0044): вход OAuth своей службы — только это устройство
    "cloud_access": (LOCAL, None), "oauth_client": (LOCAL, None), "oauth_grant": (LOCAL, None),
    "oauth_request": (LOCAL, None), "oauth_token": (LOCAL, None),
    "meta": (LOCAL, None), "schema_migrations": (LOCAL, None), "remote": (LOCAL, None), "asked": (LOCAL, None),
    "sync_known": (LOCAL, None), "sync_outbox": (LOCAL, None), "sync_object": (LOCAL, None),
    "sync_parked": (LOCAL, None), "sync_fetch": (LOCAL, None),
    # versions of one record (0059): pairs of an own record and its cloud version, and the person's answers — this
    # computer only, part of the backup, never sent
    "version_pair": (LOCAL, None), "version_answer": (LOCAL, None), "mirror_object": (LOCAL, None),
    # one record in several crystals (0063): which cloud rows are one record — this computer only, part of the backup;
    # far_page holds the opened records of a crystal kept in brief — the text of others, never in a backup
    "atom_family": (LOCAL, None), "far_page": (LOCAL, None),
    # files in place (literature, 0070): places of files, copies, facts read from the bytes, held files, equal texts,
    # the box «Для агентов», requests for a file, works with a count — this computer only, in the backup, never sent;
    # object_text is no longer a cache that is built again: it is kept here and guarded (amemo_text_guard)
    "object_place": (LOCAL, None), "object_copy": (LOCAL, None), "object_facts": (LOCAL, None),
    "object_held": (LOCAL, None), "object_text_equal": (LOCAL, None), "object_agents": (LOCAL, None),
    "file_request": (LOCAL, None), "doc_job": (LOCAL, None), "doc_job_card": (LOCAL, None),
    "doc_list_retraction": (LOCAL, None), "doc_quote_location": (LOCAL, None), "doc_quote_answer": (LOCAL, None),
    # Каталист разбирает очередь (0043): его вердикты, групповые решения, служебная память, найденные заметки
    "catalyst_verdict": (LOCAL, None), "review_batch": (LOCAL, None), "review_batch_item": (LOCAL, None),
    "catalyst_destination": (LOCAL, None), "catalyst_consent": (LOCAL, None),
    "catalyst_memory_item": (LOCAL, None), "catalyst_dependency": (LOCAL, None),
    "catalyst_exclusion": (LOCAL, None), "catalyst_suppressed": (LOCAL, None),
    "catalyst_memory": (LOCAL, None), "catalyst_note_flag": (LOCAL, None),
    # «Прибирать записи» (0101): какой текст уже пробовали прибрать и версия, которую Каталист записал сам
    "catalyst_tidy": (LOCAL, None),
    # дубликаты: решения «это разные» и объединения для отмены — там, где запись меняется (своя база или сервер
    # команды); сами изменения объединения (ревизия, статус, связи, пакет) синхронизируются как обычно
    "distinct_pair": (LOCAL, None), "record_merge": (LOCAL, None),
    # отметка «прочитано»: в своём amemo — личных кристаллов; на сервере — участников, читается только маршрутами
    # /crystals/{id}/news и /read, в обмен не входит
    "read_mark": (LOCAL, None),
    # «Новое» (0094): «Позже», «открыто» и как вернуть ответ — там, где отвечали; сами вопросы не хранятся
    "need_mark": (LOCAL, None), "need_answer": (LOCAL, None),
    # подтверждение привязки репозитория человеком — только это устройство
    "project_trust": (LOCAL, None),
    # карточки документов (0071, литература 4.3): ключи выводятся из блока bib тела; имена-метки, записи как пришли
    # и предложения — только это устройство; требования облачного кристалла к клиентам — только сервер
    "card_key": (DERIVED, None), "cite_key": (LOCAL, None), "card_raw": (LOCAL, None), "card_proposal": (LOCAL, None),
    "sync_need": (SERVER, None),
    # files in cloud crystals (0072, lit-29): witnesses of a check travel with the revision; who sent a file is known
    # only to the server; what this computer knows about the files of a crystal, the choice to send them and the cache
    # of «Открыть» never leave it
    "source_witness": (SYNCED, "revision.witnesses"), "sync_file": (SERVER, None),
    "cloud_file": (LOCAL, None), "view_cache": (LOCAL, None),
    # Zotero по желанию (0073, литература 4.5): связь с библиотекой, элементы и выделения, отправленное, окружение
    # цитат документов из Zotero — только это устройство, строки бэкапа, в обмен не идут
    "zotero_link": (LOCAL, None), "zotero_item": (LOCAL, None), "zotero_annotation": (LOCAL, None),
    "zotero_sent": (LOCAL, None), "quote_around": (LOCAL, None),
    # стили списков (0075, литература 8.7): вещь этого компьютера — в бэкап с базой, в обмен никогда
    "bib_style": (LOCAL, None),
    # запомненные файлы экспорта и прочитанные файлы импорта (0074, литература 8.1–8.2): тоже вещь этого компьютера
    "bib_export": (LOCAL, None),
    "bib_import": (LOCAL, None), "bib_import_place": (LOCAL, None),
    # только сервер команды
    "member": (SERVER, None), "access_token": (SERVER, None), "invitation": (SERVER, None), "access_ask": (SERVER, None),
    "access_log": (SERVER, None), "member_model": (SERVER, None), "sync_log": (SERVER, None),
    # страница кристалла, ссылки на неё и соседи (0063) — только сервер
    "crystal_about": (SERVER, None), "about_link": (SERVER, None), "neighbour": (SERVER, None),
    # подписанные смены владельца (0087): участнику идут на странице кристалла, не обменом
    "crystal_owner_step": (SERVER, None),
}

COLUMNS: dict[str, dict[str, str]] = {
    "ontology_snapshot": {"digest": SYNCED, "artifact": SYNCED, "templates": DERIVED},
    "crystal_ontology": {k: SYNCED for k in ("crystal", "snapshot", "generation", "lock")},
    "revision_ontology": {"revision": SYNCED, "snapshot": SYNCED},
    "atom": {"library_kind": DERIVED, "kind_definition": DERIVED, "kind_reference": DERIVED, "id": SYNCED, "kind": DERIVED, "status": SYNCED, "created_at": SYNCED, "status_changed_at": SYNCED,
             "folder": SYNCED, "crystal": SYNCED, "key": DERIVED, "kind_scheme": DERIVED,
             # the server's id when it is taken here (0059): local, the exchange speaks wire ids (amemo/sync_ids.py)
             "origin": LOCAL,
             # marks of the records this one is made of (0063): the field same of a record document
             "same": SYNCED},
    "atom_revision": {c: SYNCED for c in ("id", "atom_id", "n", "schema_version", "payload", "content_hash",
                                          "changeset_id", "valid_from", "valid_to", "recorded_at", "review_state",
                                          "reviewed_by", "reviewed_at")}
                     # 0059: origin and origin_hash map the server's id and hash; parents are wire ids
                     | {"origin": LOCAL, "origin_hash": LOCAL, "parents": SYNCED, "origin_n": LOCAL}
                     # 0065: who saved a shared text together («Сейчас», «Данные»)
                     | {"together": SYNCED},
    "source": {c: SYNCED for c in ("id", "atom_revision_id", "position", "object_id", "object_version", "selectors",
                                   "quote", "edition_id", "role", "verdict", "page", "anchor", "checked_at")},
    "catalyst_credit": {c: SYNCED for c in ("revision", "writer", "person", "role", "observed_model", "effort",
                                           "restored_from")} | {"run_id": LOCAL},
    "revision_verbatim": {"revision_id": SYNCED, "target": SYNCED, "strings": SYNCED},
    "link": {c: SYNCED for c in ("id", "rel", "src_atom", "dst_atom", "note", "qualifiers", "confidence",
                                 "changeset_id", "agent", "created_at", "retired_at", "retired_by", "rel_scheme")} | {"origin": LOCAL, "library_rel": DERIVED, "rel_definition": DERIVED, "rel_reference": DERIVED},
    "status_log": {c: SYNCED for c in ("id", "target", "record_id", "status", "agent", "reason", "changed_at")},
    "folder_log": {c: SYNCED for c in ("id", "target", "record_id", "folder_from", "folder_to", "agent",
                                       "changed_at")},
    "folder": {"path": SYNCED, "created_at": SYNCED, "created_by": LOCAL},
    "changeset": {"id": SYNCED, "agent": SYNCED, "person": SYNCED, "reason": SYNCED, "state": SYNCED,
                  "check_report": SYNCED, "created_at": SYNCED, "activity": LOCAL,
                  # the format of check_report (0082): each base computes it from the report it holds
                  "report_format": DERIVED},
    "person": {"uid": SYNCED, "name": SYNCED, "agent": LOCAL, "named_by": LOCAL},
    "review_item": {c: SYNCED for c in ("id", "target", "record_id", "atom_revision_id", "reason", "state",
                                        "changeset_id", "details", "created_at", "created_by", "claimed_by",
                                        "claimed_until", "closed_at")} | {"origin": LOCAL},
    "verification": {c: SYNCED for c in ("id", "review_item_id", "method", "outcome", "confidence", "agent", "note",
                                         "created_at")}
                    # кто из прохода Каталиста проверял и по какому месту (0043): запуск и модель — этого устройства
                    | {"run_id": LOCAL, "model": LOCAL, "place": LOCAL},
    "object": {c: SYNCED for c in ("id", "kind", "original_name", "media_type", "format_puid", "url",
                                   "retrieved_at", "created_at")},
    "object_version": {c: SYNCED for c in ("object_id", "kind", "n", "digest", "size", "recorded_at")},
    "crystal_kinds": {"crystal": SYNCED, "allowed": SYNCED, "personal": SYNCED, "changed_at": SYNCED,
                      "changed_by": LOCAL, "upgraded_at": LOCAL, "server_version": LOCAL},
    # 0061: what the person marked, the device name, the join before it is certified and the verdict of the check
    # stay here; former goes with the statements
    "key_public": {"id": SYNCED, "set": SYNCED, "public": SYNCED},
    "person_key": {c: SYNCED for c in ("person", "crystal", "id", "state", "seen", "since", "signed", "sig", "former",
                                      "next_id", "next_signed", "next_sig", "next_sig_to")}
                  | {"by": LOCAL, "stolen": LOCAL},
    "computer_key": {c: SYNCED for c in ("id", "key", "person", "signed", "sig", "cancel_signed", "cancel_sig",
                                        "cancelled", "used", "first_seen")}
                    | {"label": LOCAL, "closing": LOCAL, "join_signed": LOCAL, "join_sig": LOCAL},
    "revision_signature": {c: SYNCED for c in ("revision", "person", "role", "id", "key", "signed", "sig", "waiting",
                                              "first_seen")} | {"fits": LOCAL, "why": LOCAL},
    # each base checks a witness's signature itself (design 4.4): fits and received_at stay here
    "source_witness": {c: SYNCED for c in ("revision_wire", "position", "person", "verdict", "page", "digest",
                                           "quote_hash", "checked_at", "signed", "sig", "first_seen")}
                      | {"fits": LOCAL, "received_at": LOCAL},
}
