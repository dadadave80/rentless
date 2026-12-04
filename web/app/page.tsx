import { Dashboard } from "./dashboard";
export default function Page() {
  const parent = process.env.ENS_PARENT_NAME;
  return (
    <Dashboard
      initialName={
        process.env.ENS_AGENT_NAME || (parent ? "feed." + parent : null)
      }
    />
  );
}
