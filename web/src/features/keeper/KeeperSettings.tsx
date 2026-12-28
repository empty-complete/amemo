// The pages of «Каталист» in the settings, one lazy piece for all of them. Which address is which page and what each
// is called says settings/places.ts; the crystals he sees are drawn by rights/RightsList.
import { helperOf, type PageProps } from "../settings/places";
import { Answers } from "./Answers";
import { Background } from "./Background";
import { HelperPage } from "./HelperPage";
import { Helpers } from "./Helpers";
import { Log } from "./Log";
import { Main } from "./Main";
import { Agreed, Memory, Sentences } from "./Memory";
import { Usage } from "./Usage";
import { UsageMore } from "./UsageMore";
import "./i18n/load";

export { HelperName } from "./HelperName";

export function KeeperSettings({ page, anchor, go, back }: PageProps) {
  const helper = helperOf(page);
  if (helper) return <HelperPage key={helper} id={helper} go={go} back={back} />;
  switch (page) {
    case "answers":
      return <Answers />;
    case "background":
      return <Background go={go} back={back} />;
    case "background/log":
      return <Log />;
    case "memory":
      return <Memory go={go} />;
    case "memory/notes":
      return <Sentences key="notes" of="notes" />;
    case "memory/rules":
      return <Sentences key="rules" of="rules" />;
    case "memory/agreed":
      return <Agreed />;
    case "usage":
      return <Usage go={go} />;
    case "usage/more":
      return <UsageMore />;
    case "team":
      return <Helpers go={go} />;
    default:
      return <Main go={go} anchor={anchor} />;
  }
}
