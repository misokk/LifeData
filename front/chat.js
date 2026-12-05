let channel;
let sdk;
let generation = 0;

export function useChatClient(client) {
  sdk = client;
}

export async function stopChat() {
  generation++;
  const previous = channel;
  channel = null;
  if (previous && sdk) await sdk.removeChannel(previous);
}

export async function watchRoom(roomId, onChange, onStatus) {
  await stopChat();
  if (!sdk) return;
  const currentGeneration = generation;
  const session = (await sdk.auth.getSession()).data.session;
  if (session) await sdk.realtime.setAuth(session.access_token);
  if (currentGeneration !== generation) return;
  channel = sdk
    .channel(`room:${roomId}`)
    .on(
      "postgres_changes",
      {
        event: "INSERT",
        schema: "public",
        table: "messages",
        filter: `room_id=eq.${roomId}`,
      },
      (event) => {
        if (currentGeneration === generation) onChange(event);
      },
    )
    .on(
      "postgres_changes",
      {
        event: "INSERT",
        schema: "public",
        table: "attachments",
        filter: `room_id=eq.${roomId}`,
      },
      (event) => {
        if (currentGeneration === generation) onChange(event);
      },
    )
    .subscribe((status) => {
      if (currentGeneration === generation) onStatus(status);
    });
}
