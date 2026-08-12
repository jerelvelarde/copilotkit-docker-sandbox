"use client";

import { CopilotKit } from "@copilotkit/react-core/v2";
import "@copilotkit/react-core/v2/styles.css";

/**
 * `@copilotkit/react-core/v2` is a client module, so the provider cannot be mounted from
 * a server component — it would render without wiring any hooks up.
 */
export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <CopilotKit
      runtimeUrl="/api/copilotkit"
      // The runtime handler runs in multi-route mode (the default): GET /info,
      // POST /agent/:id/run, GET /threads. `false` pins the client to that REST shape.
      // Leaving it undefined selects "auto", whose detection landed on the single-route
      // transport here — every request went to POST /api/copilotkit and 404'd with
      // "Runtime info request failed with status 404". Pin it rather than detect it.
      useSingleEndpoint={false}
      // Without onError a bad runtime URL or missing API key leaves the chat stuck on
      // "connecting…" with no visible cause.
      onError={({ type, error, context }) => {
        console.error("[copilotkit]", type, context.source, error);
      }}
    >
      {children}
    </CopilotKit>
  );
}
