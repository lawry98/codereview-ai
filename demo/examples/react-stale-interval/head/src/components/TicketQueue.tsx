import { useEffect, useState } from "react";
import { fetchOpenTickets, type Ticket } from "../api";

const REFRESH_INTERVAL_MS = 30_000;

const PRIORITY_LABELS: Record<Ticket["priority"], string> = {
  urgent: "Urgent",
  high: "High",
  normal: "Normal",
  low: "Low",
};

function TicketRow({ ticket }: { ticket: Ticket }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <li className={`ticket ticket--${ticket.priority}`}>
      <button
        type="button"
        className="ticket__summary"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
      >
        <span className="ticket__priority">{PRIORITY_LABELS[ticket.priority]}</span>
        <span className="ticket__subject">{ticket.subject}</span>
        <span className="ticket__customer">{ticket.customerName}</span>
      </button>
      {expanded && <p className="ticket__preview">{ticket.preview}</p>}
    </li>
  );
}

export function TicketQueue() {
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [secondsSinceUpdate, setSecondsSinceUpdate] = useState(0);

  useEffect(() => {
    async function refresh() {
      try {
        setTickets(await fetchOpenTickets());
        setError(null);
        setSecondsSinceUpdate(0);
      } catch {
        setError("Could not refresh the ticket queue.");
      }
    }

    void refresh();
    setInterval(refresh, REFRESH_INTERVAL_MS);
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      setSecondsSinceUpdate(secondsSinceUpdate + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <section className="panel">
      <header className="panel__header">
        <h2>Open tickets{tickets ? ` (${tickets.length})` : ""}</h2>
        {tickets && <span className="panel__updated">Updated {secondsSinceUpdate}s ago</span>}
      </header>
      {error && (
        <p role="alert" className="panel__error">
          {error}
        </p>
      )}
      {tickets === null ? (
        <p className="panel__loading">Loading tickets...</p>
      ) : (
        <ul className="ticket-list">
          {tickets.map((ticket, index) => (
            <TicketRow key={index} ticket={ticket} />
          ))}
        </ul>
      )}
    </section>
  );
}
