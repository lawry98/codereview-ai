const API_BASE = "/api";

export type AgentStatus = "available" | "busy" | "away";

export interface Agent {
  id: string;
  name: string;
  status: AgentStatus;
  openTickets: number;
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`GET ${path} failed with status ${response.status}`);
  }
  return (await response.json()) as T;
}

export async function fetchAgents(): Promise<Agent[]> {
  const body = await getJson<{ agents: Agent[] }>("/agents");
  return body.agents;
}
