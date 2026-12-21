import { localTrial } from "./ResourceSettings";

test("only recommend a local trial with hardware data and repeated measured librarian spending", () => {
  const row = { role: "librarian", completed: 2, cost: 5 };
  const device = { hardwareConcurrency: 8, deviceMemory: 8 };
  expect(localTrial([row], device)).toEqual({ threads: 8, memory: 8 });
  expect(localTrial([row], { hardwareConcurrency: 8 })).toBeNull();
  expect(localTrial([row], { ...device, deviceMemory: 2 })).toBeNull();
  expect(localTrial([{ ...row, completed: 1 }], device)).toBeNull();
  expect(localTrial([{ ...row, role: "reviewer" }], device)).toBeNull();
  expect(localTrial([{ ...row, cost: null }], device)).toBeNull();
  expect(localTrial([{ ...row, cost: 0 }], device)).toBeNull();
});
