import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { q } from "../../api/queries";
import { usePageName } from "../../app/tabs/names";
import { fileTitle, ObjectPage } from "../../features/source/ObjectPage";

export const Route = createFileRoute("/object/$id")({
  component: function ObjectRoute() {
    const { id } = Route.useParams();
    const file = useQuery(q.object(id));
    usePageName(file.data && fileTitle(file.data), "file", file.error);
    return <ObjectPage objectId={id} />;
  },
});
