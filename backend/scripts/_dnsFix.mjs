// Repli DNS : le resolver du poste ne répond pas aux requêtes SRV de
// mongodb+srv (le NODE_OPTIONS du poste pointe sur un dns-fix.js disparu).
import dns from "node:dns";
dns.setServers(["8.8.8.8", "1.1.1.1", "8.8.4.4"]);
