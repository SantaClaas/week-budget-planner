# Self-service: syncing between a person's devices

**Phase 2 of [Network](network.md), designed and not built yet.** How a person's devices sync with each other while they're online together, with nothing stored on a server. It is the base that [table service](network.md#self-service-and-table-service) is added to. How rows merge is in [Merging changes](merge.md). What the server's mailbox and an account add is in [The sync protocol](sync.md) and [Identity, sign-in and groups](identity.md). The work is [SantaClaas/week-budget-planner#105](https://github.com/SantaClaas/week-budget-planner/issues/105).

The cryptography here has not been reviewed, like the rest (see [What the cryptography is for](identity.md#what-the-cryptography-is-for) in [Identity, sign-in and groups](identity.md)).

## Decided

Rules about what the person gets, or choices that are the project's author's.

1. **A passkey is optional in self-service.** Without one, any device in the group can add or remove a device, and the device's own lock is the guard. With one, adding and removing need the passkey (see [Who may change the group](#who-may-change-the-group)).
2. **A device is added by scanning a QR code, or by pasting a long code.** There is no short code to type, since that would need a service that looks codes up (see [Adding a device](#adding-a-device)).
3. **A deletion marker is dropped once every device in the group has it.** A device that never comes back holds that up until it's removed from the group, which the app suggests (see [Deletion markers](#deletion-markers)).
4. **Self-service has no group key.** The connection between two devices is already encrypted between their keys. The group's secret arrives with table service, where a server stores things (see [What is encrypted, and by what](#what-is-encrypted-and-by-what)).
5. **There is no backup, and the app says so** (see [Losing a device, or all of them](#losing-a-device-or-all-of-them)).
6. **What a stolen device can do is accepted** (see [Who may change the group](#who-may-change-the-group)).

## The idea

**Every device holds all the rows, and whenever two of a person's devices are online together, each gives the other what it hasn't got.** A change made on the phone reaches the tablet through the laptop if the phone and the tablet are never online at once.

- **A device knows the others by their keys.** The group's devices are listed in the group's own data, which syncs like the plan. A device connects to each of the others by its key and lets in only the ones on the list.
- **The design doesn't care how two devices connect** (see [Self-service and table service](network.md#self-service-and-table-service) in [Network](network.md)). It asks the transport for a connection to a key. Today, in a browser, that connection always goes through the relay.
- **Nothing is stored anywhere but on the devices.** The relay passes bytes on and keeps none.

```mermaid
sequenceDiagram
  participant Phone
  participant Laptop
  participant Tablet
  Note over Phone,Laptop: both online
  Phone->>Laptop: Hello: I have yours up to 12
  Laptop->>Phone: Hello: I have yours up to 30
  Phone->>Laptop: Rows changed since 30, up to 34
  Laptop->>Phone: Rows changed since 12, up to 17
  Note over Phone: goes offline
  Note over Laptop,Tablet: both online, later
  Laptop->>Tablet: Rows, among them the phone's
```

## The device list

**Who is in the group is written in the group's own data:** one row per device, merged like any other row (see [Registers](merge.md#registers) in [Merging changes](merge.md)).

| Register | Holds |
| --- | --- |
| identity | the relay it's reached through. Set when it's added, and never changed. The device's key, its id on the transport, is the row's id. |
| name | what the person calls it, at first what the browser says it is ("Firefox on Linux") |
| membership | in the group, removed, or temporary; and, where the group has a passkey, the proof that the person agreed (see [Who may change the group](#who-may-change-the-group)) |

- **A device only syncs with devices on its list.** A connection from any other key is refused.
- **No device is special.** Each can add another, and each holds everything.
- **The node id in a stamp stays its own short id** (see [Stamps and the clock](merge.md#stamps-and-the-clock) in [Merging changes](merge.md)). It isn't the device's key, and changes on an import.
- **The device's key** is the transport's (Ed25519, the iroh endpoint key), made on the device the first time syncing is turned on, kept outside the SQLite database, in IndexedDB, and wrapped where it's stored (see [Keys](identity.md#keys) in [Identity, sign-in and groups](identity.md)). It is never in an export ([`src/device/key.ts`](../../src/device/key.ts)).

## What a device keeps for syncing

Beside its rows and its clock:

| It keeps | For |
| --- | --- |
| **a counter,** which goes up each time one of its rows changes, by its own action or by a merge | numbering its changes for the other devices |
| on each row, **the counter's value when the row last changed,** and which device that change came from | finding what another device hasn't got, without sending a change back where it came from |
| per other device, **how far it has that device's changes:** the other device's counter value up to which it has merged | telling the other where to continue |
| per other device, **how far that device has its own changes** | knowing when everyone has a deletion marker |

**There is no queue of unsent changes.** What one device owes another is every row that changed after the point the other says it has, as it is now.

- **The counter goes up once per write,** an action or a merge, and every row that write touched gets the same number. "Changed after a point" needs nothing finer.
- **A row merged from another device came from it** only when it came out as that device's version, every register the same. One that came out with registers from both sides is a version only this device has, so it counts as this device's own, and goes to everyone, the sender too.
- **Rows that were there before counting began** count as this device's change 1, so a device that has nothing of this one's (0) gets them.
- **In code:** the pure part is [`src/sync/origin.ts`](../../src/sync/origin.ts) (`noteAction`, `noteMerge`, `collectSince`); the device list's values are in [`src/device/index.ts`](../../src/device/index.ts) and its row in [`src/merge/row.ts`](../../src/merge/row.ts); the tables are in [Storage](merge.md#storage) in [Merging changes](merge.md).

A stamp wouldn't do for this. It says when a value was written. What a device has to send is what changed on it, in the order it changed there, and that includes rows it merged from a third device.

## The messages

Two devices speak over one connection of the transport, which has already proven each one's key. Both sides send the same messages. They are encoded as the server's are (see [The envelope](sync.md#the-envelope) in [The sync protocol](sync.md)), and a row travels whole, as in every change (see [The idea](merge.md#the-idea) in [Merging changes](merge.md)).

| Message | Holds | The other side |
| --- | --- | --- |
| `Hello` | the protocol's version, the group's id, the sender's own counter, and how far the sender has the receiver's changes | checks the version and that the sender is on its device list, then sends `Rows` from that point |
| `Rows` | rows, and the sender's counter value they bring the receiver up to; empty when only the counter moved | checks them strictly, merges them, notes how far it now has the sender's changes, and answers `Have` |
| `Have` | the counter value the sender now has the receiver's changes up to | notes it, as how far the sender has confirmed this device's changes |
| `Refused` | why: not in the group, or a newer version is needed | see [When a device is refused](#when-a-device-is-refused) |

- **While two devices stay connected,** each sends `Rows` again whenever something changes on it, and empty `Rows` when only its counter moved, as after merging the other's rows, so that the other's `Have` confirms that counter too.
- **A row isn't sent back to the device it came from.**
- **A row that arrives older than the one held is sent back,** also when merging it changes nothing here: the sender evidently lacks it. That only happens in steady syncing when the newer one is already on its way, but after a device dropped a marker and then took in an older copy of the row, as from an import of an older file, it would otherwise never hear of the newer one from a device that got it from there.
- **Only `Have` confirms.** What a `Hello` says the sender has can lower what it confirmed, as after it was restored, never raise it: a `Have` arrives after every row the sender sent before it on that connection, its device list among them, and a `Hello` before any of them (see [Deletion markers](#deletion-markers)).
- **A device that says it has more of the other's changes than the other ever made** has outlived the other's data, for example after the other was restored from an old copy. The other then sends everything.
- **A new device has nothing,** so it gets everything: the first `Rows` it receives is a snapshot.
- **Nothing depends on order or on arriving once** (see [The idea](merge.md#the-idea) in [Merging changes](merge.md)). When a connection drops, the two say `Hello` again and continue.
- **In code:** the pure state machine is [`src/sync/protocol.ts`](../../src/sync/protocol.ts) (`createProtocolState`, `stepProtocol`), with its messages in [`src/sync/message.ts`](../../src/sync/message.ts), group ids in [`src/sync/group.ts`](../../src/sync/group.ts), and deterministic simulation in [`src/sync/simulation.test.ts`](../../src/sync/simulation.test.ts). The messages' bytes come from [`crates/protocol/`](../../crates/protocol/), in the layout under [The layout](sync.md#the-layout) in [The sync protocol](sync.md), which the transport's module exports as `encodeMessage` and `decodeMessage`.

### Finding each other

**A device tries to connect to every other device on its list:** when the app starts, when the network comes back, when the tab is looked at again, and every few minutes while it's open. A device that is online has its end open and answers. So no service has to know who is online, and the relay only does what it does for any connection.

- **The relay a device is reached through is in its row.** By default that's ours for every device (see [Self-service and table service](network.md#self-service-and-table-service) in [Network](network.md)).
- **The transport hangs when it's blocked,** so every attempt has a time limit, and "no other device is online" is something the app can say. The engine says one of: alone, syncing (a connected device hasn't confirmed everything it's owed), in step, removed, or a newer version is needed.
- **With a handful of devices, each connects to each.** Nothing needs a route.
- **Two devices that connect to each other at once** keep the connection the lower key opened and close the other. Each side decides that alone, the same way, so one connection is left without a word between them.
- **One connection carries one stream, both ways,** for the protocol `week-budget-planner/sync`. The name has no version, since `Hello` carries it: an older app still connects, and can be told that a newer version is needed.
- **A merge is saved under the save lock,** on the rows as they are stored, so a save in a tab can't land between the merge and its write. If it can't be saved, the connection is closed, and the rows come again when the devices next connect.
- **In code:** the engine is [`src/sync/engine.ts`](../../src/sync/engine.ts) (`start`), which takes the transport and the storage as a `Link` and a `Keeper`, so it imports neither and two engines run against each other in its tests. [`src/sync/link.ts`](../../src/sync/link.ts) is its `Link` on the transport, and `createKeeper` in [`src/storage/database.ts`](../../src/storage/database.ts) its `Keeper` on the database.
- **Where it runs:** [`src/syncing/index.ts`](../../src/syncing/index.ts) starts it in the one tab that holds syncing's Web Lock, with the transport on the device's key and the relay of the app's own origin. While the relay can't be reached, the status says so, and it tries again every few minutes. It reaches for the other devices again when the network comes back and when the tab is shown.
- **Turning syncing on** makes the device's key and a group of one, keeps the group's id in the device's vault beside the key ([`src/device/vault.ts`](../../src/device/vault.ts)), and puts this device on its own list, named as the browser says what it is. An app that starts on a device in no group asks the vault and loads nothing more, so the app starts as before for someone who doesn't sync. A screen to turn it on is [SantaClaas/week-budget-planner#99](https://github.com/SantaClaas/week-budget-planner/issues/99).

### When a device is refused

| Why | The device |
| --- | --- |
| not in the group | It was removed. It turns syncing off, says so, and keeps its plan (see [Removing a device](#removing-a-device)). |
| a newer version is needed | It stops syncing with that device and offers to reload, as when another tab runs a newer version. |

**The refused device closes the connection, not the one that refused it.** Of two devices, only the one that receives last can know everything arrived: a device may drop what it received but hadn't read yet when the other side closes. So a device that sends `Refused`, or `Declined` to one asking to join, waits until the other closes, or until its wait for the next message runs out, and only then closes its end. What the refused device sent before it read the refusal still arrives meanwhile, such as the `Hello` a removed device sends as it connects; it's dropped unread, and the wait goes on. Stopping syncing closes such a connection at once.

## What is encrypted, and by what

- **The transport encrypts each connection between the two devices' keys,** and each side knows the other's key from its device list. The relay in between can't read or change anything.
- **So self-service needs no key of the group's.** A group key is for what is stored where the group's devices aren't: the mailbox. It, the sealed copies and the key epochs arrive with table service (see [Encrypting changes and snapshots](identity.md#encrypting-changes-and-snapshots) in [Identity, sign-in and groups](identity.md)).
- **What a device stores stays as it is today:** in the browser's storage, protected by the device's own lock.

## Who may change the group

**Adding and removing a device are the two things that could lock a person out or let someone in.** Self-service has no server to check them, so the devices check them.

**Without a passkey,** any device in the group can add or remove another, and the guard is the device's own lock. Someone holding one of the person's devices unlocked can then do what the person can: remove the other devices, or add their own.

**With a passkey,** the group holds the passkey's record (its id and public key) in its own data, and from then on a change to a device's membership is only valid with the passkey's signature over it. Every device checks that itself, when it merges the change, without asking anyone.

- **How:** the device making the change asks the browser for the passkey with user verification. The challenge it signs is a hash of the change: the device's key, what happens to it, the group, and the stamp. The signature is stored in the membership register, so any device can check it at any time, also long after.
- **A change that needs a proof and has none is refused whole,** like anything else that fails the strict check (see [What is received is checked](merge.md#what-is-received-is-checked) in [Merging changes](merge.md)).
- **Turning this on is itself a change that any device in the group can make. Turning it off, or adding a passkey, needs a passkey that's on the group** (see [The group's passkeys](#the-groups-passkeys)). So the passkey protects from the moment it's set, not before: whoever holds an unlocked device of a group without one could set their own. That is one more reason to offer it when syncing is set up.
- **A passkey works without a server.** The browser makes it and signs with it for the app's address; checking a signature needs only the public key. The check runs in the Rust module, in [`crates/passkey/`](../../crates/passkey/): the steps of WebAuthn Level 3's assertion check that hold without a session, on RustCrypto's `p256` and `ed25519-dalek`, for ES256 and EdDSA keys. Its cryptography sits behind a seam, so another library can take RustCrypto's place where it builds; graviola does for native builds, and the tests check that both agree. It's our own code because no maintained library checks an answer against a challenge it didn't make itself: [webauthn-rs-core](https://crates.io/crates/webauthn-rs-core) (0.6) draws the challenge itself and keeps it in a state only it builds, and [webauthn_rp](https://crates.io/crates/webauthn_rp) (0.3) draws 128-bit challenges itself, too short for a hash of the change (decided on [SantaClaas/week-budget-planner#98](https://github.com/SantaClaas/week-budget-planner/issues/98)). The record keeps the key as the browser's `getPublicKey()` gives it, so nothing reads CBOR, and the signature counter isn't checked, since synced passkeys keep it at zero.
- **Why it's a choice:** a passkey prompt is one more thing to understand before two devices can sync, and some devices have no passkey that syncs to them. A person who wants only their phone and laptop in step may not want it. The app offers it when syncing is set up, and says what it guards against.

**The risk that's left is accepted.** A stolen, unlocked device can read and change the plan until it's removed, and in a group without a passkey it can change the group too. The person is presumably still in control of their other devices, which hold the whole plan: they remove the stolen one, and in the worst case leave the group and make a new one with the devices they have.

**What a stolen, unlocked device can still do, with a passkey on the group:** read the plan it has, and change it, until it's removed. It can't remove the others or add its own. Its stamps can be written to win every conflict, which nothing stops inside a group of one person's devices (see [Keys](identity.md#keys) in [Identity, sign-in and groups](identity.md)).

### The group's passkeys

**Passkeys only add up.** The group keeps a list of passkey records, and a proof made by any passkey on it holds. Adding a passkey needs a proof from one that's already there, so a person can add the passkey their second password manager keeps. No passkey comes off the list alone; turning the guard off takes them all off, with a proof. So while the guard is on, the list only grows, and which proofs hold doesn't depend on the order in which a device hears of changes: every device that has the same list accepts the same proofs.

- **The list is one register of the group's settings row**, `passkeys`: the records (each the credential's id, its COSE algorithm and its key as SubjectPublicKeyInfo), the proof of the change that set it, and the device list it was set over (see below). Like any register, the later stamp wins, so two devices that each add a passkey at the same time keep only the later one; the person adds the other again.
- **Turning the guard on signs the device list as it stands.** The first passkey's change carries a proof over the list as the device turning it on has it: each device's key, its membership and that register's stamp. Those memberships hold without a proof of their own, and every later membership change needs one. The person sees two prompts: one to make the passkey, one to sign with it.
- **A membership change, and a change to the list, is checked against the list it lands on.** A device merges incoming rows, checks every membership and `passkeys` register that changed, and refuses the whole `Rows` message if one doesn't hold.
- **When the list changes, the device checks its own memberships again.** A membership it merged before it heard of the guard, and that the new list neither signed nor proves, is set back as if the change had never arrived: a device that was added becomes unknown again, and a removal doesn't take. Only turning the guard on or off can cause it, since while it's on the list only grows.
- **The challenge** is the SHA-256 of a labelled encoding of what the change does, so a proof can't be moved to another change or another group: for a membership, the label `week-budget-planner membership 1`, the group's id, the device's key, its new status and the register's stamp; for the list, the label `week-budget-planner passkeys 1`, the group's id, the records in order, the stamp and, when turning it on, the hash of the device list it signs.
- **The check runs at the sync engine's edge** ([`src/sync/engine.ts`](../../src/sync/engine.ts)), through the transport's module, before the pure protocol merges the rows; the protocol gets the verdicts with the rows, so it stays synchronous and testable without the module.


## Adding a device

**A device that's in shows a code, and the new device reads it.** The code holds what the new device needs to find the old one and to prove it read the code: the old device's key, its relay, and a secret of 128 random bits that works once, for ten minutes.

```mermaid
sequenceDiagram
  actor Person
  participant Old as Device that's in
  participant New as New device
  Person->>Old: "Add a device" (passkey check, if the group has one)
  Old->>Person: shows the code, as a QR code and as text to copy
  Person->>New: scans or pastes the code
  New->>Person: what to do with a plan already here?
  New->>Old: connects to the key from the code, through the relay
  Note over New,Old: the transport proves to the new device<br/>that this is the device whose code it read
  New->>Old: Join: its name, its relay, and a proof that it knows the secret
  New->>Person: shows the comparison digits
  Old->>Person: "Let this device in?", with its name and the same digits
  Person-->>Old: confirms, having seen both devices show the same digits
  Old->>New: Admitted: the group's id
  Note over New: drops the plan here, if that was the choice
  Old->>New: Rows: everything, the device list with the new device in it
```

- **No server takes part,** beyond the relay passing bytes. The new device finds the old one by the key in the code, so nothing has to look anything up, and it works with any relay.
- **Nobody in between can step in.** The new device connects to the very key it read from the screen, and the transport proves the other end holds it. The secret proves to the old device that whoever connects read its screen.
- **The code is 79 characters of base32** (RFC 4648: capital letters and the digits 2 to 7, no padding), which a QR code holds in its compact alphanumeric mode: the code's version (1), the device's key (32 bytes) and the secret (16 bytes), and the relay's URL after them only when it isn't the app's own, which the new device already loaded the app from. A pasted code may bring spaces, line breaks and small letters, which are read as if they weren't there and as capitals. In code: [`src/sync/join/code.ts`](../../src/sync/join/code.ts).
- **It's long on purpose.** It's scanned with the camera, after the app has asked (see [Browser permissions](security.md#browser-permissions) in [Security](security.md)), or copied and pasted, for example through the person's own notes. It is not for typing. A short code would need a service that turns it into a key, and self-service has none.
- **The old device shows the code and the new one reads it,** and not the other way round, for the reason given under [Adding a device](identity.md#adding-a-device) in [Identity, sign-in and groups](identity.md).
- **Someone who sees the code** and uses it within its ten minutes, before the person does, would be asking to join, under any name it likes. So both devices show the same six **comparison digits**, and the old device asks only once the person has seen that they match: whoever connected with a copied code has another key, so other digits, and can't know which the person's device shows. The code works once, whether the person lets the device in or not.
- **What's proven, exactly** (to be reviewed, like the rest, see [What the cryptography is for](identity.md#what-the-cryptography-is-for) in [Identity, sign-in and groups](identity.md)):
  - **The proof** is HMAC-SHA256, keyed with the code's secret, over the label `week-budget-planner join 1` in UTF-8, the old device's key and the new device's key, 32 bytes each. The keys make it good for this one connection only, and the secret never travels. The old device checks it with the Web Crypto API's `verify`, which takes as long whichever byte differs.
  - **The comparison digits** are the first 4 bytes of SHA-256 over the label `week-budget-planner compare 1` and the same two keys, as a whole number big-endian, modulo a million, as six digits ("482 913").
  - **Each label names its purpose and its version,** so neither value can stand in for the other or for anything else made from the same secret or keys. The tests' expected values were computed with Python's `hmac` and `hashlib`, apart from the code under test.
  - **The browser's own cryptography does it,** the Web Crypto API, with nothing more to download. Another platform implements the same construction with its own, and matches the same values.
  - In code: [`src/sync/join/proof.ts`](../../src/sync/join/proof.ts); the two sides are [`src/sync/join/request.ts`](../../src/sync/join/request.ts) and [`src/sync/join/admit.ts`](../../src/sync/join/admit.ts), and [`src/syncing/index.ts`](../../src/syncing/index.ts) puts them in the app (`invite`, `join`).
- **A plan already on the new device:** an example week nobody kept, or an empty plan, is dropped. Otherwise the device asks whether to use the group's plan or to add this device's activities to it (see [Joining](sync.md#joining) in [The sync protocol](sync.md)). It asks before it sends anything, and drops the plan only once the other device let it in. Dropped means gone, without deletion markers, which would delete the same rows on every device of the group.
- **The new device syncs on the connection it joined on,** taking the device that let it in as in the group until the device list it sends holds that device's row. Joining shares the sync protocol's name on the transport, and differs only in its first message, which is encrypted, so the relay can't tell a join from a sync.
- **Approved later** (see [Approved later, by a device that's in](identity.md#approved-later-by-a-device-thats-in) in [Identity, sign-in and groups](identity.md)) needs the two devices to meet through the relay anyway, so in self-service it saves nothing over the code. It belongs to table service, where the mailbox can hold the request.

## Removing a device

1. On a device that's in, the person picks the device in the list and removes it, with a passkey check if the group has one.
2. That device writes the removal into the device list.
3. Every device that merges it stops letting the removed device connect.
4. The removed device, the next time it reaches one of them, is told it's not in the group, turns syncing off and keeps its plan.

- **There's no key to renew,** since nothing is stored outside the devices.
- **What the removed device already has, it keeps.**
- **Until a device has heard of the removal, it still syncs with the removed one.** With a passkey on the group, that can change the plan but not the group. Without one, the removed device could, in that time, remove the others on a device that hasn't heard. That is the case the passkey closes.
- **A device that reappears after it was removed** joins again like a new one.
- **Turning syncing off** on the removed device forgets its key and its group, and drops the group's device list and what it knew of the others' progress, without deletion markers. Its key is on the list as removed, so a new one is made when it joins again. The vault is emptied first, so a device stopped in between doesn't sync, and the group it next joins or makes drops what's left of the list.
- **A device doesn't remove itself.** It would stop syncing before any other device heard of it, so the removal would never arrive.
- **In code:** `remove` in [`src/syncing/index.ts`](../../src/syncing/index.ts) writes the removal through `removeDevice` in [`src/database/plan-repository.ts`](../../src/database/plan-repository.ts), an action like any other. The engine ([`src/sync/engine.ts`](../../src/sync/engine.ts)) says "removed" when this device is refused as not in the group, or merges its own removal, and syncing then stops in the tab that runs it and turns itself off before the lock passes on. Another tab that takes the lock then reads the empty vault and doesn't start.

## Losing a device, or all of them

- **A lost device** is removed from another one. The plan is on every device that's left.
- **Every device lost, or the only one:** the plan is gone. Self-service keeps no copy anywhere else.
- **So the app says it plainly** when syncing is turned on, offers the export (see [Export, import and reset](persistence.md#export-import-and-reset-required) in [Persistence](persistence.md)), and reminds a person who has only one device in the group. A backup that needs no thought is what table service adds.

## Deletion markers

**A deletion marker is dropped once every device in the group has it.** A device knows that from what the others tell it: each says how far it has this device's changes, and a marker is a change with a number.

- **No clock is involved,** and no device ever brings a deleted row back: while any device could still hold the row unmarked, the marker stays.
- **A device that is gone holds it up.** Markers are then kept, which costs a little space and nothing else. The device list shows when each device last synced, and the app suggests removing one that hasn't for months. Once it's removed, it no longer counts.
- **A temporary device counts while it's on the list,** since it may hold a row unmarked as well as any other device. Once it's taken off the list it no longer counts, and it's refused like any device that isn't on the list (see [A window that keeps nothing](#a-window-that-keeps-nothing)).
- **A device on the list that this device doesn't know of yet,** because another device added it, can't hold a confirmation up. So a device only counts what another confirmed with `Have`, which arrives after that device's rows, the new device's row among them, and not what its `Hello` says (see [The messages](#the-messages)). The device that added the new one keeps its markers until the new one confirmed them.
- **An activity's marker waits for every block that points at it,** deleted or not, since a block always travels with its activity's row.
- **A device only knows what the others told it directly.** Where two devices are never online together and only meet through a third, each keeps the other's markers longer than it would need to. Passing on what one knows about a third is possible later, and isn't needed to be correct.
- **A removed device that joins again** comes as a new one, and "add this device's activities" then means what it says: rows it still has come back, also ones deleted since.
- **An older copy brought back,** by importing an older export or restoring a browser's data from a backup, brings back what it holds in the same way, rows deleted since among them, once their markers were dropped: nothing can tell those rows from new ones without keeping their ids. While a marker is kept, it still wins.
- **Dropping a marker isn't a change.** It deletes the row here and nothing else: the counter and the clock stay, and no other device has to fetch anything.
- **In code:** the rule is [`src/sync/marker.ts`](../../src/sync/marker.ts) (`findDroppable`, `drop`), which the state machine runs after each message and each change here, giving back `drop-markers`; the engine deletes them from storage under the save lock, where the step was made (`dropMarkers` in [`src/database/plan-repository.ts`](../../src/database/plan-repository.ts)). If that fails, they stay stored and are found again on the next step.

With the mailbox the same rule works better still: it knows how far each device has read, and tells each one (see [Dropping deletion markers](sync.md#dropping-deletion-markers) in [The sync protocol](sync.md)).

## The clock

**A device corrects its clock by the time of the server that serves the app.** Every response from the app's own address carries the time, and the app is loaded from there anyway, so nothing new is needed; it has to be a fresh response, not one the service worker answered from its cache (see [A clock that is wrong](merge.md#a-clock-that-is-wrong) in [Merging changes](merge.md)). Offline, it uses the last difference it knew.

## A window that keeps nothing

A window without the database, such as a private one, can join for as long as it's open (see [The limited storage levels](merge.md#the-limited-storage-levels) in [Merging changes](merge.md)):

- **It's added like any device,** by the code, and its row says it's temporary.
- **It counts** for dropping deletion markers while it's on the list, like any other device (see [Deletion markers](#deletion-markers)).
- **Its row is taken off the list** by any device that hasn't seen it for a day. It holds nothing the others don't have once it has synced, and what it hadn't sent when it closed is lost.

## What the relay learns

Self-service passes through nothing else of ours.

| It sees | Why | What reduces it |
| --- | --- | --- |
| each device's key and its IP address | it carries the connection | another relay (see [Self-service and table service](network.md#self-service-and-table-service) in [Network](network.md)) |
| which devices connect to which, so which devices belong together | every packet names the device it's for | nothing here |
| when a device joins: a key it hasn't seen before connects to one it has | the same | nothing here; joining looks like any other connection otherwise |
| when a person's devices are online, and when something changes | the connections and their traffic | nothing here |
| roughly how much changed | the size of what passes | padding, as for the mailbox |

It doesn't learn who the person is, what the plan holds, or anything of it. It has no account to tie the devices to.

## What the person does

Only the steps; the screens are [SantaClaas/week-budget-planner#99](https://github.com/SantaClaas/week-budget-planner/issues/99).

- **Turning syncing on:** read what it does and what passes through a relay; choose whether to guard the group with a passkey; then add a device.
- **Adding a device:** on a device that's in, "Add a device"; scan or paste the code on the new one; confirm on the first what is asking; on the new one, choose what happens to a plan already there.
- **Removing a device:** pick it in the list; pass the passkey check if the group has one.
- **Afterwards nothing:** the devices sync when they're online together, and the status says whether another device is reachable.

## Tests

**Each device's side of the protocol is a pure state machine** (see [The two state machines](sync.md#the-two-state-machines) in [The sync protocol](sync.md)): messages, time and "something changed here" in; messages, rows to merge and things to store out. The simulation builds on the merge's (see [Tests](merge.md#tests) in [Merging changes](merge.md)):

- **Several devices that are never all online together,** connections that drop at every point, and devices that are added, removed and restored from an old copy, with a seeded scheduler. Half the runs connect the devices only along a chain, so some never meet; the other half connect every device with every other, as the app does, so markers get dropped and a device added on one meets the others.
- **What must hold:**
  - a change made on one device reaches every device that stays in the group and is ever online with one that has it;
  - devices that have exchanged everything show the same plan;
  - a deleted row never comes back, whenever markers are dropped, unless an older copy brought it back (see [Deletion markers](#deletion-markers));
  - devices that have exchanged everything hold the same rows, apart from markers some of them have dropped;
  - a removed device gets nothing new from a device that has heard of the removal;
  - with a passkey on the group, a membership change without its proof changes no device's list.
- **The proof's checks,** with what they accept and each thing they refuse.

## Terms

Technical terms, for code and docs (see [Terms](network.md#terms) in [Network](network.md)):

| Term | Meaning |
| --- | --- |
| **Device list** | The group's devices, as rows in the group's own data. |
| **Counter** | A device's count of changes to its rows, by its own actions and by merges. It numbers what other devices have to fetch. |
| **Proof** | A passkey's signature over a change to the device list, kept with the change so any device can check it. |
