import ReactDOM from "react-dom/client";
import "./index.css";
import App from "./App.tsx";

ReactDOM.createRoot(document.getElementById("root")!).render(<App />);

// Tell the inline boot guard in index.html that the bundle arrived and rendered,
// so it does not offer a reload for an app that is actually running.
(window as unknown as { __voxelBootOk?: () => void }).__voxelBootOk?.();
