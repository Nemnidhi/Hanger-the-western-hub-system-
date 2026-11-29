import { useEffect, useState } from "react";
import { api } from "./api";

// The shop's name for the staff app's header and sign-in page (public: the website shows it too).
export function useShopName() {
  const [name, setName] = useState("");
  useEffect(() => {
    api<{ brandName: string }>("/api/shop/info")
      .then((info) => {
        setName(info.brandName);
        document.title = `${info.brandName} · Staff`;
      })
      .catch(() => undefined);
  }, []);
  return name;
}
