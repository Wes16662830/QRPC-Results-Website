import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./App";
import { ClubProvider } from "./club";
import { SeasonProvider } from "./season";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <ClubProvider>
        <SeasonProvider>
          <App />
        </SeasonProvider>
      </ClubProvider>
    </BrowserRouter>
  </StrictMode>,
);
