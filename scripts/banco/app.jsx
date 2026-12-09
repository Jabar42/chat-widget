import React from "react";
import { createRoot } from "react-dom/client";
import ChatWidget from "WIDGET";
createRoot(document.getElementById("root")).render(<ChatWidget hermesUrl="ws://127.0.0.1:8799" brandName="Banco" />);
