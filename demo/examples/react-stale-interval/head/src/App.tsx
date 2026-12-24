import { AgentList } from "./components/AgentList";
import { TicketQueue } from "./components/TicketQueue";

export function App() {
  return (
    <main className="app">
      <header className="app__header">
        <h1>Support desk</h1>
      </header>
      <div className="app__columns">
        <TicketQueue />
        <AgentList />
      </div>
    </main>
  );
}
