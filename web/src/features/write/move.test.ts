import { QueryClient } from "@tanstack/react-query";
import { q } from "../../api/queries";
import { movedTo } from "./move";

test("the move line names the crystal, the parent of a namesake, or records left without a folder", () => {
  const qc = new QueryClient();
  const main = { id: "m", name: "Дом", main: true, atoms: 2, created_at: "" };
  const work = { ...main, id: "w", name: "Работа", main: false };
  const inbox = { ...work, id: "i", name: "Входящие", purpose: "inbox" as const };
  qc.setQueryData(q.crystals().queryKey, { crystals: [main, work, inbox] });
  const folders = ["Планы", "Склад/Планы"].map((path) => ({ path, name: "Планы", count: 1, children: [] }));
  qc.setQueryData(q.folders({ crystal: main.id, author: "library" }).queryKey, {
    folders,
    unfiled: 0,
    total: 2,
    keeper: 0,
  });
  const a = { ref: "a", crystal: main };
  const b = { ref: "b", crystal: work };
  const capture = { records: [{ ref: "c", crystal: inbox }] };
  expect(movedTo(qc, capture, null)).toBe("Перенесено в «Входящие»");
  expect(movedTo(qc, capture, "Склад/Планы")).toBe("Перенесено в «Склад › Планы»");
  expect(movedTo(qc, { folder: { path: "Склад/Дела", crystal: "m" } }, "")).toBe("Перенесено в «Дом»");
  expect(movedTo(qc, { records: [a] }, "Склад/Планы")).toBe("Перенесено в «Склад › Планы»");
  expect(movedTo(qc, { records: [b] }, "Склад/Планы")).toBe("Перенесено в «Планы»");
  expect(movedTo(qc, { records: [a, b] }, null)).toBe("2 записи теперь без папки");
  expect(movedTo(qc, { records: [a, { ...a, ref: "c" }] }, null)).toBe("2 записи перенесены в «Дом»");
});
