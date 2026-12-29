import "@fontsource-variable/schibsted-grotesk";
import { createRoot } from "react-dom/client";
import { Home } from "./Home.tsx";
import { RunPage } from "./RunPage.tsx";
import "./style.css";

const id = /^\/runs\/([^/]+)/.exec(location.pathname)?.[1];
createRoot(document.getElementById("root")!).render(id ? <RunPage id={id} /> : <Home />);
// The sections do not exist until now, so go to the one in the address.
if (location.hash) requestAnimationFrame(() => document.getElementById(location.hash.slice(1))?.scrollIntoView());
