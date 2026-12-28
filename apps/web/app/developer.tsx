import { useLoaderData } from "react-router";
import { Applications, CatalogLink } from "./applications";
import { type Clients, UsageSummary } from "./components/usage-summary";
import { loadWorkspace, Workspace } from "./workspace";

export const clientLoader = () => loadWorkspace("developer");
export default function Developer() {
  const { section, data, panel, extra } = useLoaderData<typeof clientLoader>();
  return (
    <Workspace section={section} data={data}>
      <Applications data={data} admin={false} team={panel} />
      <UsageSummary rows={extra as Clients | null} />
      <CatalogLink />
    </Workspace>
  );
}
