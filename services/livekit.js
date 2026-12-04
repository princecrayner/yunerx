// Talks to LiveKit. The package is loaded on demand, so this works whether it ships as ESM or CommonJS.

let sdk = null;

async function load() {

    if (!sdk) {
        sdk = await import("livekit-server-sdk");
    }

    return sdk;

}

function settings() {

    const url = process.env.LIVEKIT_URL;
    const apiKey = process.env.LIVEKIT_API_KEY;
    const secret = process.env.LIVEKIT_API_SECRET;

    if (!url || !apiKey || !secret) {
        throw new Error("LiveKit is not set up (LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET).");
    }

    return { url, apiKey, secret };

}

// The address the browser connects to (wss://...)
function publicUrl() {
    return settings().url;
}

// A pass that lets one person into one class
async function makeToken({ identity, name, room, canPublish, canUpdateOwnMetadata, ttl }) {

    const { AccessToken } = await load();
    const { apiKey, secret } = settings();

    const token = new AccessToken(apiKey, secret, { identity, name, ttl });

    // every permission is spelled out, so nothing is allowed by accident
    token.addGrant({
        roomJoin: true,
        room,
        canPublish,
        canSubscribe: true,
        canPublishData: false,
        canUpdateOwnMetadata: !!canUpdateOwnMetadata
    });

    return token.toJwt();

}

async function roomApi() {

    const { LiveKitAPI } = await load();
    const { url, apiKey, secret } = settings();

    // the server API uses https, the browser uses wss
    const host = url.replace(/^wss:/, "https:").replace(/^ws:/, "http:");

    return new LiveKitAPI({ host, apiKey, secret });

}

async function createRoom(name, maxParticipants) {

    const api = await roomApi();

    return api.room.createRoom({
        name,
        emptyTimeout: 5 * 60,      // an empty room closes after 5 minutes
        maxParticipants
    });

}

async function deleteRoom(name) {

    const api = await roomApi();

    return api.room.deleteRoom(name);

}

// LiveKit's number for "microphone" in its list of track sources
const MICROPHONE = 2;

// Lets a student speak (microphone only), or takes it away again
async function setSpeaker(roomName, identity, allow) {

    const api = await roomApi();

    // the full set is sent each time so nothing else is lost (the student still needs to raise a hand)
    const permission = allow
        ? {
            canSubscribe: true,
            canPublish: true,
            canPublishData: false,
            canUpdateMetadata: true,
            canPublishSources: [MICROPHONE]
        }
        : {
            canSubscribe: true,
            canPublish: false,
            canPublishData: false,
            canUpdateMetadata: true
        };

    return api.room.updateParticipant(roomName, identity, { permission });

}

// How many people other than the host are allowed to speak right now
async function countSpeakers(roomName, hostIdentity) {

    const api = await roomApi();

    const participants = await api.room.listParticipants(roomName);

    return participants.filter((participant) =>
        participant.identity !== hostIdentity &&
        participant.permission &&
        participant.permission.canPublish
    ).length;

}


// Forces a person out of the class
async function removeParticipant(roomName, identity) {

    const api = await roomApi();

    return api.room.removeParticipant(roomName, identity);

}

module.exports = { publicUrl, makeToken, createRoom, deleteRoom, setSpeaker, countSpeakers, removeParticipant };
