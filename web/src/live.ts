import { useEffect, useRef, useState } from "react";

/**
 * Live updates from the server (orders, messages, chats). Every screen shares one connection (the
 * side bar's counts and the page open under them), which the browser reconnects by itself; after a
 * reconnect each `onReconnect` runs, so anything missed while offline is reloaded.
 */
interface Listener {
  types: Set<string>;
  onEvent: { current: (type: string, data: Record<string, string>) => void };
  onReconnect: { current: (() => void) | undefined };
  setConnected: (up: boolean) => void;
}

let source: EventSource | null = null;
const listeners = new Set<Listener>();
const attached = new Set<string>();
let wasDown = false;

function open() {
  if (source) return source;
  source = new EventSource("/api/events");
  attached.clear();
  wasDown = false;
  source.onerror = () => {
    wasDown = true;
    listeners.forEach((listener) => listener.setConnected(false));
  };
  source.onopen = () => {
    listeners.forEach((listener) => listener.setConnected(true));
    if (wasDown) {
      wasDown = false;
      listeners.forEach((listener) => listener.onReconnect.current?.());
    }
  };
  return source;
}

function listen(type: string) {
  if (attached.has(type) || !source) return;
  attached.add(type);
  source.addEventListener(type, (event) => {
    const data = JSON.parse((event as MessageEvent).data);
    listeners.forEach((listener) => listener.types.has(type) && listener.onEvent.current(type, data));
  });
}

export function useLive(types: string[], onEvent: (type: string, data: Record<string, string>) => void, onReconnect?: () => void) {
  const [connected, setConnected] = useState(true);
  const handler = useRef(onEvent);
  const reconnect = useRef(onReconnect);
  handler.current = onEvent;
  reconnect.current = onReconnect;
  const key = types.join(",");

  useEffect(() => {
    const listener: Listener = { types: new Set(key.split(",")), onEvent: handler, onReconnect: reconnect, setConnected };
    open();
    listeners.add(listener);
    listener.types.forEach(listen);
    return () => {
      listeners.delete(listener);
      if (!listeners.size && source) {
        source.close();
        source = null;
      }
    };
  }, [key]);

  return connected;
}
