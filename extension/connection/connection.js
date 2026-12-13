/** WebSocket connection to the Python bridge. */


/** Connects to the bridge and runs the actions it requests. */
class BridgeConnection {
  /**
   * @param {string} pairingCode - Shared secret with the Python side.
   * @param {Object<string, Function>} actions - Allowed actions by name.
   */
  constructor(pairingCode, actions) {
    this.pairingCode = pairingCode;
    this.actions = actions;
    this.socket = null;
    setInterval(() => this.send({ type: "ping" }), PING_INTERVAL_MS);
  }

  /** Open a connection, unless one is already open or opening. */
  connect() {
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) return;

    this.socket = new WebSocket(BRIDGE_URL);
    this.socket.onopen = () =>
      this.send({ type: "hello", token: this.pairingCode });
    this.socket.onmessage = (event) => this.handleRequest(event.data);
  }

  /** Send a message if the connection is open. */
  send(message) {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message));
    }
  }

  /** Run the requested action and send back its result or error. */
  async handleRequest(data) {
  let id;

  try {
    const message = JSON.parse(data);

    if (!message || typeof message !== "object") {
      throw new Error("Invalid message format");
    }

    const { action, args } = message;
    id = message.id;

    if (!Object.hasOwn(this.actions, action)) {
      throw new Error(`Unknown action: ${action}`);
    }

    const result = await this.actions[action](args ?? {});
    this.send({ id, result });

  } catch (error) {
    this.send({
      id,
      error: error instanceof Error
        ? error.message
        : "Unknown error"
    });
  }
}
}