import React from "react";
import { createRoot } from "react-dom/client";
import ChatWidget from "WIDGET";
createRoot(document.getElementById("root")).render(<ChatWidget hermesUrl="ws://127.0.0.1:8799" brandName="Varsana" brandSubtitle="Asistente virtual" welcomeMessage="🙏 ¡Bienvenida a Varsana! Soy Ananda. ¿En qué puedo ayudarte?" />);
