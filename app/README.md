# Rocket! web app

React + React Three Fiber client for the `SiegeGame` contract. Setup, the file map and how everything
fits together are in the [main README](../README.md).

```bash
npm run dev      # http://localhost:5173 (local chain: start `npx hardhat node` in ../contracts first)
npm test         # unit and property tests (vitest + fast-check)
npm run build    # type-check and production build; VITE_NETWORK=sepolia targets the live contracts
```
