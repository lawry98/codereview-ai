import { useEffect, useState } from "react";
import { fetchAgents, type Agent } from "../api";

const STATUS_LABELS: Record<Agent["status"], string> = {
  available: "Available",
  busy: "On a ticket",
  away: "Away",
};

export function AgentList() {
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchAgents()
      .then((result) => {
        if (!cancelled) setAgents(result);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load agents.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (error) {
    return (
      <p role="alert" className="panel__error">
        {error}
      </p>
    );
  }
  if (!agents) {
    return <p className="panel__loading">Loading agents...</p>;
  }

  return (
    <section className="panel">
      <h2>Agents</h2>
      <ul className="agent-list">
        {agents.map((agent) => (
          <li key={agent.id} className={`agent agent--${agent.status}`}>
            <span className="agent__name">{agent.name}</span>
            <span className="agent__status">{STATUS_LABELS[agent.status]}</span>
            <span className="agent__load">{agent.openTickets} open</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
