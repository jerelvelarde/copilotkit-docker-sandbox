import { SandboxWorkbench } from "@/components/SandboxWorkbench";
import { DEFAULT_MODEL_SPEC, parseModelSpec } from "@/lib/model";

export default function Page() {
  // Server component, so the spec is read from the environment here and passed down as a
  // plain string. `parseModelSpec` never touches credentials, so this cannot leak a key.
  const spec = process.env.SANDBOX_COPILOT_MODEL ?? DEFAULT_MODEL_SPEC;

  let modelLabel: string;
  try {
    modelLabel = parseModelSpec(spec).label;
  } catch {
    // A malformed spec still fails loudly on the first message via resolveModel; don't
    // block the dashboard from rendering over it.
    modelLabel = spec;
  }

  return <SandboxWorkbench modelLabel={modelLabel} />;
}
