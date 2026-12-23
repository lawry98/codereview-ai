import { AgentList } from "./components/AgentList";

export function App() {
  return (
    <main className="app">
      <header className="app__header">
        <h1>Support desk</h1>
      </header>
      <div className="app__columns">
        <AgentList />
      </div>
    </main>
  );
}
