import { createFileRoute } from "@tanstack/react-router";
import { JoinPage } from "../features/team/JoinPage";

/** Страница приглашения сервера команды: https://<адрес>/join#<код> → /ui/join (без оболочки приложения). */
export const Route = createFileRoute("/join")({ component: JoinPage });
