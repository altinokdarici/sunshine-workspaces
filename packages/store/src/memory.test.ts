import { runStoreContract } from "./contract.js";
import { createMemoryStore } from "./index.js";

runStoreContract("memory", createMemoryStore);
