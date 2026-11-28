import { PageTitle } from "@/components/ui";
import { StatusLive } from "@/components/status-live";
import { ActionButton } from "@/components/client";

export const metadata = { title: "Status" };

export default function StatusPage() {
  return (
    <>
      <PageTitle title="Status" kicker="Live health of the worker, inbox and integrations.">
        <ActionButton url="/api/internal/poll-now" label="Poll now" done="Queued" />
      </PageTitle>
      <StatusLive />
    </>
  );
}
