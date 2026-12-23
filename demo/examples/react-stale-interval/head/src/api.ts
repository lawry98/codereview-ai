const API_BASE = "/api";

export type AgentStatus = "available" | "busy" | "away";

export interface Agent {
  id: string;
  name: string;
  status: AgentStatus;
  openTickets: number;
}

export type TicketPriority = "urgent" | "high" | "normal" | "low";

export interface Ticket {
  id: string;
  subject: string;
  customerName: string;
  priority: TicketPriority;
  preview: string;
  createdAt: string;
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

export async function fetchOpenTickets(): Promise<Ticket[]> {
  const body = await getJson<{ tickets: Ticket[] }>("/tickets?status=open");
  return body.tickets;
}
