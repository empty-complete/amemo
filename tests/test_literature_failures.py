"""Every row of the failure table of the literature design (chapter 13) has a test or a snapshot.

A rule test without a database: it only reads source files. A row names one or more checks:
"tests/<file>.py::<function>", "web/<file>.test.tsx::<title>" or "web/tools/literature-scenes/<file>.mjs::<scene>".
The test fails when a named check does not exist. A row with no check yet names why in OPEN; such a row may
only wait for a part that is still being written, or be marked as a known gap of 0.1.0a19.
"""
from __future__ import annotations

import ast
from functools import cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

STILL_WRITTEN = {"lit-30", "gap"}      # lit-30: «Сверено у автора»

TABLE: list[tuple[str, list[str]]] = [
    ("файл не читается при добавлении", [
        "tests/test_lit1_repairs.py::test_an_unreadable_file_is_reported_without_its_full_path",
        "tests/test_objects.py::test_unreadable_file_is_an_object_error"]),
    ("файл меняется, пока его читают", [
        "tests/test_documents_add.py::test_p6_2_the_text_of_a_big_file_changed_while_read_is_dropped",
        "tests/test_lit1_repairs.py::test_a_file_written_while_it_is_hashed_is_refused_and_not_remembered"]),
    ("очень большой файл", [
        "tests/test_places.py::test_a_place_with_the_same_size_and_time_is_not_read_again",
        "tests/test_places.py::test_a_place_whose_file_changed_is_checked_by_its_digest"]),
    ("путь или буква диска заняты другим файлом", [
        "tests/test_places.py::test_a_file_changed_in_place_moves_its_place_to_the_new_version",
        "tests/test_lit1_repairs.py::test_a_copy_of_another_edition_under_the_same_number_is_not_this_version"]),
    ("читатель PDF сохранил выделения в файл", [
        "tests/test_same_text.py::test_p6_12_the_same_text_with_other_bytes_is_a_new_version_without_questions"]),
    ("текст файла изменился", [
        "tests/test_same_text.py::test_p6_13_a_changed_text_gives_source_changed"]),
    ("статья скачана дважды с разными байтами", [
        "tests/test_card_parts.py::test_another_file_adds_a_known_file_to_the_card_once",
        "tests/test_card_sync.py::test_p10_15_the_same_work_from_two_computers_becomes_one_pair"]),
    ("DOI по образцу принадлежит цитируемой статье", [
        "tests/test_card_pairs.py::test_p5_11_one_trusted_doi_merges_and_a_doi_from_a_pattern_only_proposes",
        "tests/test_cards_pattern.py::test_p5_22_doi_from_xmp_first_without_trailing_marks_and_never_only_from_the_references",
        "tests/test_cards_quiet.py::test_p5_8_search_finds_a_card_by_a_trusted_doi_and_not_by_a_doi_from_a_pattern"]),
    ("сеть ответила 404, 204, 429, тайм-аутом", [
        "tests/test_lookup_adapters.py::test_p5_23_every_adapter_against_recorded_answers",
        "tests/test_lookup_adapters.py::test_p5_23_a_doi_without_an_answer_does_not_become_a_title_search",
        "tests/test_lookup_adapters.py::test_a_trickling_answer_ends_at_one_deadline_and_a_redirect_is_https_only_with_its_body_unread"]),
    ("файл RIS в Windows-1251 или 1252; сломанный .bib", [
        "tests/test_import.py::test_p8_1_samples_of_four_programs_read_right_in_five_encodings",
        "tests/test_import.py::test_a_broken_entry_is_named_by_its_line_and_the_others_are_read"]),
    ("личные заметки в RIS N1 или annote", [
        "tests/test_import.py::test_p8_5_notes_and_keywords_stay_out_of_the_card"]),
    ("Zotero закрыт, доступ не включён, не виден из WSL", [
        "tests/test_zotero_client.py::test_p9_1_closed",
        "tests/test_zotero_client.py::test_p9_1_forbidden",
        "tests/test_zotero_read.py::test_p9_1_one_line_for_each_answer_of_zotero"]),
    ("Zotero принял соединение и оборвал его", [
        "tests/test_zotero_client.py::test_p9_1_connection_dropped_without_answer_is_not_closed"]),
    ("данные Zotero переехали или восстановлены", [
        "tests/test_zotero_client.py::test_p9_1_another_server_id",
        "tests/test_zotero_refresh.py::test_p9_1_another_server_id_and_412_read_the_picked_collections_whole"]),
    ("элемент Zotero слит или удалён", [
        "tests/test_zotero_refresh.py::test_p9_14_a_removed_item_is_found_by_the_full_list_and_its_card_stays",
        "tests/test_zotero_refresh.py::test_p9_16_a_key_that_comes_back_lives_again_and_the_same_file_under_a_new_key_is_found"]),
    ("элемент в корзине Zotero", [
        "tests/test_zotero_refresh.py::test_p9_14_a_removed_item_is_found_by_the_full_list_and_its_card_stays",
        "tests/test_fake_zotero.py::test_deleted_does_not_exist_trash_does"]),
    ("список ключей пришёл не весь или изменился посередине", [
        "tests/test_zotero_refresh.py::test_p9_15_an_incomplete_list_or_a_moving_library_marks_nothing_gone"]),
    ("Zotero прочитал в файле не все страницы", [
        "tests/test_zotero_quotes.py::test_p7_11_a_page_zotero_did_not_read_comes_from_the_file",
        "tests/test_zotero_text.py::test_p7_14_the_split_is_trusted_only_with_exactly_indexed_pages"]),
    ("у файла в Zotero ещё нет текста (404)", [
        "tests/test_zotero_quotes.py::test_p7_9_an_attachment_without_zotero_text_is_read_from_the_file"]),
    ("человек цитирует документ, а Zotero закрыт и файла не достать", [
        "tests/test_zotero_quotes.py::test_p7_12_zotero_closed_the_hint_checks_and_without_the_file_the_record_stays"]),
    ("местный API не отдал выделений", [
        "tests/test_highlights.py::test_p9_8_highlights_saved_in_the_pdf_are_read_without_zotero",
        "tests/test_highlights.py::test_p9_8_missing_fields_of_a_zotero_highlight_do_not_stop_the_reading"]),
    ("Zotero отказал во вложении-ссылке", [
        "tests/test_zotero_send.py::test_p9_28_refusals_of_zotero"]),
    ("в окне Zotero выбрано разрешение на один раз", [
        "tests/test_zotero_send.py::test_p9_21_a_one_time_permission_creates_only_items_and_send_files_writes_nothing"]),
    ("«Передать файлы» нажато, а разрешение уже снято", [
        "tests/test_zotero_send.py::test_a_spent_one_time_key_answers_401_and_reads_as_a_spent_key"]),
    ("Zotero ответил 412 с другим Zotero-Server-ID", [
        "tests/test_zotero_client.py::test_p9_1_412_carries_the_server_id",
        "tests/test_zotero_send.py::test_p9_28_refusals_of_zotero"]),
    ("Zotero ответил 429", [
        "tests/test_zotero_send.py::test_p9_28_refusals_of_zotero"]),
    ("в окне Zotero нажат отказ", [
        "tests/test_zotero_send.py::test_the_window_of_permission_is_asked_as_documented_and_waited_for",
        "tests/test_zotero_send.py::test_p9_28_refusals_of_zotero"]),
    ("связь с Zotero оборвалась посередине отправки", [
        "tests/test_zotero_send.py::test_p9_22_a_broken_connection_after_creation_creates_nothing_twice"]),
    ("файл дошёл до Zotero с другим md5", [
        "tests/test_zotero_send.py::test_send_files_uploads_again_into_the_attachment_that_is_there",
        "tests/test_zotero_send.py::test_files_cut_off_after_their_attachments_were_made_still_go"]),
    ("файл больше 4 ГБ или не читается при отправке", []),
    ("Zotero старше 10.0.6", [
        "tests/test_zotero_send.py::test_p9_25_zotero_10_0_5_reads_but_does_not_send",
        "tests/test_zotero_send.py::test_zotero_10_0_5_is_too_old_to_send"]),
    ("старый облачный сервер не принимает запись без файла", [
        "tests/test_files_optional.py::test_an_older_server_gets_no_unit_whose_file_is_not_here_until_the_file_is_back",
        "tests/test_files_optional.py::test_a_choice_not_to_send_does_not_go_to_an_older_server"]),
    ("участник с amemo 0.1.0a18 в кристалле с карточками", [
        "tests/test_cards_exchange.py::test_the_first_card_stops_a_client_that_did_not_name_cards_and_the_others_go_on",
        "tests/test_cards_exchange.py::test_p10_34_a_member_stopped_by_the_stop_sign_gets_the_card_after_the_update_without_a_click"]),
    ("сверка автора была неверной или нечестной", []),
    ("подпись свидетельства не сошлась, или её ключ отозван", []),
    ("у человека или у сервера ключей ещё нет", []),
    ("сервер знает ключ человека, а свидетельство пришло без подписи", []),
    ("источники в теле стоят в другом порядке, чем при сверке", []),
    ("приложение старше службы и не умеет выбирать документы", [
        "web/src/features/documents/DocumentsPage.test.tsx::приложение без команды выбора: «Обновите приложение.», поля пути нет"]),
    ("файл лежит только во временной папке", [
        "tests/test_held.py::test_a_document_picked_in_a_temporary_folder_is_held_and_let_go_when_it_has_a_place"]),
    ("Zotero назвал адрес файла на чужой машине или файл не документного типа", [
        "tests/test_zotero_files.py::test_p9_26_another_machine_a_network_path_or_a_strange_address_is_refused",
        "tests/test_zotero_files.py::test_p9_26_a_text_file_and_a_file_in_the_folders_of_amemo_are_refused"]),
    ("копию убирают, а другой файл в это время меняется", [
        "tests/test_copies.py::test_p6_16_remove_is_refused_when_nowhere_else_in_amemo_folders_temp_or_trash_and_when_the_file_changed"]),
    ("прежняя копия с несколькими версиями", [
        "tests/test_copies.py::test_p6_15_version_3_is_kept_without_1_and_2_and_two_documents_share_one_copy",
        "tests/test_copies.py::test_earlier_copies_are_noted_and_counted"]),
    ("человек не ответил на «Где лежат файлы?»", [
        "tests/test_held.py::test_p6_8_held_bytes_survive_a_restart_save_puts_them_in_uploads_delete_keeps_a_cited_file",
        "tests/test_held.py::test_p10_36_the_snapshot_carries_the_held_bytes"]),
    ("бэкап восстановлен на другом компьютере", [
        "tests/test_places.py::test_locate_finds_a_file_by_its_place_outside_the_documents_folder",
        "web/tools/ui-review-documents.mjs::list-missing"]),
    ("облачный файл только в сети (диск не скачал)", [
        "tests/test_online_only.py::test_a_file_only_online_is_refused_by_name_and_counted_in_a_folder",
        "tests/test_online_only.py::test_a_known_file_freed_by_the_drive_is_read_only_when_the_person_opens_it"]),
    ("запомненный файл экспорта правили руками", [
        "tests/test_export.py::test_p8_7_a_remembered_file_is_written_only_by_refresh_and_never_over_a_hand_edit"]),
    ("файл .csl человека не сработал, сломан, больше 1 МБ, с DOCTYPE или раздувает себя макросами", [
        "tests/test_style_file.py::test_p8_23_a_bad_file_is_refused_before_the_table",
        "tests/test_style_file.py::test_p8_23_macros_that_blow_up_stop_on_time_and_the_process_is_gone",
        "tests/test_cite_csl.py::test_p8_17_a_broken_style_file_is_a_refusal_not_a_crash",
        "tests/test_styles_table.py::test_p4_16_an_added_row_without_a_file_and_a_file_over_1_mb_are_refused_a_removed_style_stays"]),
    ("у зависимого стиля нет родителя", [
        "tests/test_styles.py::test_p8_25_a_dependent_style_prints_by_its_parent_needs_it_and_works_after_it_is_removed",
        "tests/test_style_file.py::test_a_dependent_style_names_its_parent_and_is_tried_on_the_parent_file"]),
    ("нет сети при «Скачать»", [
        "tests/test_style_fetch.py::test_p8_26_a_missing_file_is_nothing_found_and_no_redirect_is_followed",
        "tests/test_style_fetch.py::test_p8_26_download_is_one_request_a_file_to_the_csl_repository"]),
    ("стиль последнего выбора убран", [
        "tests/test_styles.py::test_p8_22_the_last_choice_removed_opens_on_elsevier_and_without_it_on_the_first"]),
    ("программа просит убранный стиль", [
        "tests/test_references_api.py::test_p8_29_p11_7_the_tool_gives_the_list_of_the_window_and_refuses_a_removed_style"]),
    ("стиль не печатает обозначение стандарта", [
        "tests/test_cite_csl.py::test_p8_19_a_standard_in_elsevier_ieee_and_apa_is_printed_with_its_designation"]),
    ("два человека правят одну карточку облачного кристалла", [
        "tests/test_card_sync.py::test_both_sides_merge_by_fields_and_only_the_same_field_is_to_look_at"]),
    ("агент назвал путь вне папки документов", [
        "tests/test_file_requests.py::test_p6_26_a_program_asks_the_person_adds_and_the_path_then_resolves",
        "tests/test_document_tool.py::test_p11_2_a_file_of_a_person_elsewhere_gives_no_text_until_for_ai_and_never_a_path"]),
    ("автор забрал файл с сервера", [
        "tests/test_sync_log_files.py::test_p4_17_a_witness_and_a_taken_file_write_rows_of_the_journal"]),
]

OPEN = {
    "сверка автора была неверной или нечестной": "lit-30",
    "подпись свидетельства не сошлась, или её ключ отозван": "lit-30",
    "у человека или у сервера ключей ещё нет": "lit-30",
    "сервер знает ключ человека, а свидетельство пришло без подписи": "lit-30",
    "источники в теле стоят в другом порядке, чем при сверке": "lit-30",
    "файл больше 4 ГБ или не читается при отправке": "gap",       # amemo/zotero/send.py has FILE_MAX, no test
}


@cache
def _python_tests(path: str) -> frozenset[str]:
    tree = ast.parse((ROOT / path).read_text(encoding="utf-8"))
    return frozenset(n.name for n in ast.walk(tree)
                     if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name.startswith("test_"))


def _exists(check: str) -> bool:
    path, _, name = check.partition("::")
    if not (ROOT / path).is_file():
        return False
    if path.endswith(".py"):
        return name in _python_tests(path)
    text = (ROOT / path).read_text(encoding="utf-8")
    if path == "web/tools/ui-review-documents.mjs":
        return name in text.partition("const states = `")[2].partition("`")[0].split()
    if path.endswith(".mjs"):
        return f'"{name}"(page)' in text
    return f'test("{name}"' in text or f'it("{name}"' in text


def test_the_table_has_every_row_of_chapter_13_once():
    rows = [row for row, _ in TABLE]
    assert len(rows) == 56 and len(set(rows)) == 56


def test_every_named_check_exists():
    missing = [check for _, checks in TABLE for check in checks if not _exists(check)]
    assert missing == []


def test_a_row_without_a_check_names_why_and_only_a_row_without_a_check_does():
    empty = {row for row, checks in TABLE if not checks}
    assert empty == set(OPEN)
    assert set(OPEN.values()) <= STILL_WRITTEN
