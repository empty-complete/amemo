// The service explains itself in English phrases (service/gate.py, gate/main.go): the screen knows them by words.
import { cloudMock } from "../../mocks/access";
import { detailKey, policyPage } from "./api";

test("the reasons of the service have their codes, an unknown one is said in general", () => {
  const codes = {
    "the public address helper is damaged: reinstall amemo": "damaged",
    "the public address helper is not installed with this amemo": "not_shipped",
    "the public address helper stopped": "stopped",
    "cannot start: boom": "stopped",
    "the public address stopped working: amemo is trying again": "lost",
    "the cloud port is off (AMEMO_CLOUD_PORT=off)": "port_off",
    "the cloud port 8768 is busy: free it and restart amemo": "port_busy",
    "the cloud port must differ from the service port": "port_same",
    "port 8767 is the amemo service itself: only the cloud port may be public": "port_same",
    "the tailnet gave no https name: turn on HTTPS for the tailnet": "no_public",
    "the public address is not available: Funnel not available; x": "no_public",
    "cannot ask the tailnet about public addresses: eof": "no_public",
    "the address got no certificate: timeout": "no_public",
    "the sign-in to Tailscale was not finished": "not_finished",
    "something new": "unknown",
  };
  for (const [detail, code] of Object.entries(codes)) expect(detailKey(detail), detail).toBe(code);
});

test("the page of the Tailscale rules is given only where they are the matter", () => {
  const access = cloudMock.now();
  expect(policyPage({ ...access, detail: "the public address helper stopped" })).toBeNull();
  const url = "https://login.tailscale.com/admin/acls";
  const detail = "this tailnet does not allow public addresses: its admin must turn on Funnel";
  expect(policyPage({ ...access, detail })).toEqual({ url, only: false });
  expect(policyPage({ ...access, detail, action_url: url })).toEqual({ url, only: true });
});
