import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { WagmiProvider } from "wagmi";
import App from "./App";
import { armAmbience } from "./audio/ambience";
import "./index.css";
import { SiegeProvider } from "./web3/SiegeProvider";
import { wagmiConfig } from "./web3/wagmi";

const queryClient = new QueryClient();
armAmbience();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <SiegeProvider>
          <App />
        </SiegeProvider>
      </QueryClientProvider>
    </WagmiProvider>
  </StrictMode>,
);
