/** FAQ copy for zk-voting.org/faq (English). {brand} is the display name. */

export default {
  "faq": {
    "meta": {
      "title": "FAQ · {brand}",
      "description": "Questions about {brand}: private ballots, polls and votes, self-hosting, and what this project does not do. There is nothing to deposit."
    },
    "navLabel": "FAQ sections",
    "menu": "Sections",
    "homeLink": "Home",
    "onThisPage": "On this page",
    "pager": {
      "prev": "Previous",
      "next": "Next"
    },
    "group": {
      "start": "Getting started",
      "faqs": "FAQs",
      "info": "Info"
    },
    "links": {
      "resources": "Resources",
      "home": "Home",
      "faq": "This FAQ",
      "poll": "Poll vs Vote",
      "vision": "Vision",
      "host": "Self-host",
      "forum": "Community forum",
      "demo": "Voting demo",
      "github": "Source code",
      "email": "Email",
      "docs": "Node guides"
    },
    "deploy": {
      "terminalLabel": "Self-host quickstart",
      "terminalComment": "# run your own node",
      "title": "How to deploy",
      "nav": "How to deploy",
      "lede": "Run the node yourself. Do not deploy a pool, a bridge, or a token sale. Those pieces are not in this software.",
      "start": {
        "q": "How do I start a node?",
        "a": "Get the code and run one script. It asks for the site's address, makes the passwords, starts everything with Docker, and prints a link. You choose the rest in the browser. This website is only the explanation. It is not the node."
      },
      "platforms": {
        "q": "Which platforms?",
        "a": "Docker Compose, Coolify, Dokploy, or CapRover. The node can stay private behind a Tailscale sidecar."
      },
      "not": {
        "q": "What should I not deploy?",
        "a": "Do not deploy a lending pool, a bridge for deposits, or a token sale. This software does not include them. Do not put a contract of your own on a public network either: civic votes of all groups are meant to share one, and the setup page knows it."
      }
    },
    "welcome": {
      "title": "Welcome",
      "nav": "Welcome",
      "lede": "Notes for voters, officials, and people deciding whether to host a node. This is not a lending protocol. There is nothing to deposit.",
      "p1": "{brand} is a not-for-profit, open-source way for a group to run its own elections and polls. A civic vote is one person, one vote, and only its total is opened. Separately, a host can run an advisory token signal on Ethereum mainnet. That signal is not a civic election: weight comes from an ERC-20 at one finalized block, there is no registration, signing is free, and the choice stays public.",
      "p2": "These pages follow the landing page. They explain how a poll differs from a vote, what is public, what is designed to stay private, and how a group hosts its own node. They are not a promise that a deploy satisfies an elections statute.",
      "disclaimerTitle": "Disclaimer",
      "disclaimer": "This site is general information. It is not legal advice and it is not a certification. {brand} is under active development, and nobody outside the project has audited it yet. Do not use it for a binding election today. Passing a vote never auto-executes anything."
    },
    "quick-links": {
      "title": "Quick Links",
      "nav": "Quick Links",
      "lede": "The pages and rooms that exist for this project. There is no borrow screen, no lend screen, and no place to deposit funds.",
      "note": "Markets, liquidations, reserve auctions, incentive programs, and price buckets are not part of {brand}. If a page asks you to deposit or to buy a token, it is not this project."
    },
    "glossary": {
      "title": "Glossary",
      "nav": "Glossary",
      "lede": "Short definitions. They match the landing page, and they leave out anything this project does not do.",
      "note": "Definitions are simplified and may not be a complete specification.",
      "civic": {
        "term": "Civic election",
        "def": "One person, one vote, with registration and a secret ballot."
      },
      "signal": {
        "term": "Token signal",
        "def": "An advisory poll weighted by an ERC-20 at one finalized Ethereum block. There is no registration, and the choice stays public. It does not use the civic L2."
      },
      "poll": {
        "term": "Poll",
        "def": "A contest that the site counts. It publishes per-choice counts and turnout by the hour, with a delay, after a gate."
      },
      "vote": {
        "term": "Vote",
        "def": "A civic vote: a contest that is counted on Ethereum. Nobody sees how it stands before the end, and only its total is ever opened."
      },
      "roll": {
        "term": "Roll",
        "def": "The people who may vote in one election, as numbers. It holds no names, wallet addresses, or document numbers."
      },
      "commitment": {
        "term": "Entry on the roll",
        "def": "A number that the voter's own device makes for one election. It is not a wallet address and not a document number, and in another election the same person has another one."
      },
      "revote": {
        "term": "Voting again",
        "def": "Not possible in a civic vote: each person has one ballot, and it is final. A poll can allow it, if the site has chosen so before the start. Then the last ballot counts."
      },
      "gate": {
        "term": "Gate",
        "def": "For a poll, choice counts stay hidden until 100 voters have cast their first ballot, or the scheduled end arrives, whichever comes first."
      },
      "block": {
        "term": "Hourly block",
        "def": "A published slice of a poll's per-choice counts. An hour with fewer than 10 ballots merges forward until a block has at least 10. A published block is designed to stay as first published."
      },
      "receipt": {
        "term": "Receipt",
        "def": "Shows that a ballot was accepted. It doesn't show how you voted."
      },
      "guardian": {
        "term": "Guardian",
        "def": "Somebody who holds a part of the key of a civic vote. Several guardians together open its total after the end, and Ethereum accepts nothing but a total with a proof. The operator has no part of the key."
      },
      "l2": {
        "term": "Civic L2",
        "def": "What a group runs for its own civic votes: an operator that takes encrypted ballots, adds them up, and brings them to Ethereum with a proof. It is not a general-purpose chain."
      },
      "uuid": {
        "term": "Prover",
        "def": "The program that proves that encrypted ballots were added up rightly. It runs on the group's server, or on a Linux machine of its own for larger votes. It never sees how anybody voted."
      },
      "mock": {
        "term": "Practice chain",
        "def": "A small chain that comes with every node, for trying things out. Its contract believes the node, and the pages say so on every such vote."
      }
    },
    "general": {
      "title": "General",
      "nav": "General",
      "lede": "What the project is, what it costs, and what it refuses to claim.",
      "what": {
        "q": "What is {brand}?",
        "a": "A not-for-profit, open-source voting system any group can run itself. Zero-knowledge proofs show that only people on the roll have voted, each one once, and that the total is the sum of their ballots. Individual choices are never published. Nobody outside the project has audited it yet."
      },
      "features": {
        "q": "What are the key features?",
        "a": "Self-hosting with everything chosen in the browser, and one person, one vote in a civic vote that Ethereum checks. Polls that show how they stand by the hour, after a gate. A separate advisory token signal that is not a secret ballot. Public reasons for whoever was refused. Receipts that don't show how you voted. Ten languages. An AGPL license, no fee for voters, and no product token."
      },
      "who": {
        "q": "Who is it for?",
        "a": "Any body that needs a roll, a ballot, and a result people can check: cities, counties, unions, cooperatives, boards, schools, clubs, and observers."
      },
      "fees": {
        "q": "What are the fees?",
        "a": "Voters are not charged. There is no deposit, no origination fee, and no interest. A host pays for its own servers. On the civic L2, the operator's minimally funded Ethereum key pays to submit batches. On a token signal, signing a ballot is free. Delegating that token is the transaction that costs gas."
      },
      "audit": {
        "q": "Has it been audited?",
        "a": "No. Nobody outside the project has audited it yet. The code is public under AGPL-3.0-or-later. Until then civic votes run on a practice chain or a test network only. There is no paid bug-bounty program."
      },
      "down": {
        "q": "What if this website goes down?",
        "a": "This website only explains the project. A group's election runs on the node that group hosts. The software is open source, so someone else can serve the same pages from the repository. A node can also stay on a private network."
      },
      "admin": {
        "q": "Does anyone control every election?",
        "a": "No. Each group runs its own node and owns its roll. Officials on that node make votes, admit people, and record a public reason when they refuse somebody. None of that is a back door that shows choices, and in a civic vote none of them can change the result."
      }
    },
    "elections": {
      "title": "Elections",
      "nav": "Elections",
      "lede": "A contest with a roll and a ballot. Not a liquidity pool.",
      "what": {
        "q": "What is an election here?",
        "a": "A contest with a roll, a ballot, and a published result. Whoever makes it chooses a poll or a civic vote. Once people vote, nothing about it can change."
      },
      "many": {
        "q": "Can one node run many elections?",
        "a": "Yes. One civic L2 can hold any number of elections. Anyone can run a civic L2, and there is no limit on how many exist."
      },
      "id": {
        "q": "How is an election identified?",
        "a": "By a number of its own on the site. A civic vote also has a number on the shared contract, under the number of the group's L2, so two groups do not share a record just by using the same name."
      },
      "districts": {
        "q": "Can districts be nested?",
        "a": "Yes. A city, county, or district can run elections and referendums with nested districts, measures, and articles. That structure lives on the group's roll. It is not a separate chain."
      }
    },
    "registration": {
      "title": "Registration",
      "nav": "Registration",
      "lede": "Joining a roll. Nothing is deposited and nothing is lent.",
      "join": {
        "q": "How does someone join a civic election?",
        "a": "They register with a passkey or an email code; a site can offer Ethereum wallets as well. An official admits them. Registering for one election does not enroll someone in every contest on the node."
      },
      "stored": {
        "q": "What is stored on the roll?",
        "a": "A number that the voter's own device has made for this election. Not a name, not a wallet address, and not a document number."
      },
      "deposit": {
        "q": "Is registration a deposit?",
        "a": "No. Nothing of value is locked, escrowed, or lent. There is no collateral and no price bucket."
      },
      "token": {
        "q": "Does a token balance put me on the roll?",
        "a": "Not for a civic election. A token signal is separate: holding the chosen ERC-20 at one finalized block is the credential, there is no sign-up, and the choice stays public."
      }
    },
    "ballots": {
      "title": "Ballots",
      "nav": "Ballots",
      "lede": "Marking a choice and proving you were allowed to mark it.",
      "cast": {
        "q": "How is a ballot cast?",
        "a": "The voter marks a choice. Their own device closes the ballot, proves that it is valid and comes from somebody on the roll, and sends it without a name. Voters are not charged for that."
      },
      "change": {
        "q": "Can I change my vote?",
        "a": "Not in a civic vote: each person has one ballot, and it is final. A poll can allow it, if the site has chosen so before the start. Then the last ballot counts."
      },
      "proof": {
        "q": "What does the proof show?",
        "a": "That the ballot comes from somebody on the roll who has not voted yet, and that it is well formed. It doesn't show who that is, or which option was marked. Ethereum accepts nothing without it."
      },
      "back": {
        "q": "What do I get back?",
        "a": "A receipt that shows that your ballot is there. It doesn't show how you voted."
      }
    },
    "polls": {
      "title": "Polls",
      "nav": "Polls",
      "lede": "A contest that the site counts, and that can show how it stands by the hour, after a gate.",
      "what": {
        "q": "What is a poll?",
        "a": "A contest that the site counts. It publishes per-choice counts and turnout by the hour, with a delay, after a gate. It is quicker to make than a civic vote, and its privacy is weaker: the site could open a single ballot, though the ballot doesn't say whose it is."
      },
      "when": {
        "q": "When do choice counts appear?",
        "a": "Once 100 voters have cast their first ballot, or at the scheduled end, whichever comes first. Each hour publishes 30 minutes after it closes."
      },
      "small": {
        "q": "What if an hour is small?",
        "a": "An hour with fewer than 10 ballots merges forward until a block has at least 10."
      },
      "blocks": {
        "q": "Do published hourly blocks change?",
        "a": "No. If voting again is allowed, replaced ballots show up only in the final count."
      }
    },
    "votes": {
      "title": "Votes",
      "nav": "Votes",
      "lede": "A civic vote: counted on Ethereum, and closed until its end.",
      "what": {
        "q": "What is a vote?",
        "a": "A civic vote. Nobody sees how it stands before the end, not even whoever runs the site. Then only the total is opened, and Ethereum checks a proof of it."
      },
      "read": {
        "q": "When can choices be read?",
        "a": "After the end, and only the total. Every guardian makes a part of the key in their own browser, and the whole key is never in one place. Several guardians together open the total. The operator has no part of the key. With too few ballots the total stays closed for good."
      },
      "why": {
        "q": "Why choose a vote instead of a poll?",
        "a": "When the decision matters, or when a running count would add pressure. Nobody has to believe whoever runs the site: a wrong count has no proof."
      },
      "rank": {
        "q": "Can a vote be ranked choice?",
        "a": "Not a civic vote: it takes one answer for each question. Ranked choice is available in polls."
      }
    },
    "results": {
      "title": "Results",
      "nav": "Results",
      "lede": "What is visible while a contest is open, and what is posted after the deadline.",
      "open": {
        "q": "What is published while a contest is open?",
        "a": "For a civic vote, nothing about how it stands. How many ballots are on Ethereum can be read there. A poll publishes turnout by the hour, and per-choice counts once 100 voters have cast their first ballot, or at the scheduled end, whichever comes first."
      },
      "deadline": {
        "q": "What happens after the end?",
        "a": "No more ballots are accepted. The last batch of a civic vote goes to Ethereum. Then the guardians open their parts, and as soon as enough of them have, Ethereum checks a proof of the total. A poll is counted by the site."
      },
      "extra": {
        "q": "What if an operator or a guardian disappears?",
        "a": "Anybody can go on in place of an operator, with what is on Ethereum. A vote needs only some of its guardians, for example three of five. If too few of them come, the result stays closed."
      },
      "execute": {
        "q": "Does the tally carry out the decision?",
        "a": "No. Passing a vote never auto-executes anything. Outcomes are verifiable. Acting on them stays with the people."
      },
      "check": {
        "q": "How can an outsider check?",
        "a": "For a civic vote, Ethereum has checked a proof for every batch of ballots and for the result. Anyone can check there that it is the vote that the guardians have signed, with a small open-source program and without asking the site. The result of a poll comes with a proof that the browser checks."
      }
    },
    "privacy": {
      "title": "Privacy",
      "nav": "Privacy",
      "lede": "The choice is the secret. The process is the public part.",
      "private": {
        "q": "What is designed to stay private?",
        "a": "What somebody has chosen. The ballot is closed on the voter's own device, and in a civic vote no single ballot is ever opened. Who has cast which ballot is not known either. Receipts don't show how you voted."
      },
      "public": {
        "q": "What is public?",
        "a": "How many people were admitted or refused, and why. The roll of a civic vote, as numbers without names. The questions, the times, and the result with its proof. A poll also publishes turnout and per-choice counts by the hour, after a gate."
      },
      "delay": {
        "q": "Why wait to publish turnout?",
        "a": "So that nobody can match a person who leaves a polling place with a number that goes up at that moment. The delay is the hourly schedule. Counts are not padded."
      },
      "signal": {
        "q": "Is a token signal private?",
        "a": "No. In a token signal the choice stays public. Secret ballots are the civic election."
      }
    },
    "officers": {
      "title": "Officers",
      "nav": "Officers",
      "lede": "The group that hosts the node owns the roll. Officers have jobs, not a master key.",
      "who": {
        "q": "Who operates a node?",
        "a": "The group that hosts it. They own the node, the roll, and the record. No vendor account is required to start, and there is no vendor lock-in."
      },
      "jobs": {
        "q": "What do officials do?",
        "a": "They make the vote, invite guardians, admit people, and record a public reason when they refuse or remove somebody. They can call a vote off before it starts. A host can also publish its own pages."
      },
      "read": {
        "q": "Can an officer read how people voted?",
        "a": "Not in a civic vote: ballots are closed with the guardians' key, and the operator has no part of it. Only several guardians together with the operator could open single ballots, and these don't say whose they are. In a poll the site holds the key."
      }
    },
    "dq": {
      "title": "Disqualification",
      "nav": "Disqualification",
      "lede": "Barring someone is a public, coded change. It is not a silent flag.",
      "why": {
        "q": "Why might a registered person be barred?",
        "a": "Registered is not the same as eligible. An official can bar someone for a stated reason code, for example not of age, not resident, a duplicate, or a court order. The code is public so a purge cannot hide."
      },
      "evidence": {
        "q": "Where does the evidence go?",
        "a": "Personal evidence stays off the chain and off the public pages. The public record is the reason code and a hash of the evidence, so a later review can match a sealed file to what was recorded."
      },
      "barred": {
        "q": "Can a barred person vote anyway?",
        "a": "No. Only people on the roll can make a valid proof, and Ethereum accepts no ballot without one. A roll is final shortly before the start."
      }
    },
    "receipts": {
      "title": "Receipts",
      "nav": "Receipts",
      "lede": "It shows that your ballot is there. It does not show the option you marked.",
      "what": {
        "q": "What is on a receipt?",
        "a": "Numbers that show that a ballot was accepted. Enough to look it up, not the option that was marked. If a screen says which option you chose, that is a bug."
      },
      "check": {
        "q": "How do I check that it counted?",
        "a": "On the node that ran the election, open the receipt page and paste the receipt, or use the file that the node gave you. The page says whether that ballot was accepted. It does not show how anybody voted."
      },
      "pressure": {
        "q": "Can someone demand my receipt as proof of my choice?",
        "a": "A receipt doesn't show how you voted, so it cannot satisfy somebody who demands proof of a choice. But no software can protect a person who is watched while they vote, or stop somebody who wants to show what their own device knows."
      }
    },
    "token": {
      "title": "Not a token",
      "nav": "Not a token",
      "lede": "There is no project token, no reward for voting, and nothing to deposit.",
      "product": {
        "q": "Is there a {brand} token?",
        "a": "No. There is no product token, no paid tier, and no reward for voting. The license is AGPL-3.0-or-later. The repository is not a way to make money."
      },
      "signal": {
        "q": "Then what is a token signal?",
        "a": "An optional advisory mode on Ethereum mainnet. The host picks an existing ERC-20. Weight comes from that token at one finalized block. Delegated voting power is read there. It is not a secret ballot, it does not use the civic roll, and the result does not execute anything."
      },
      "markets": {
        "q": "Are there incentive programs or liquidity pools?",
        "a": "No. There is nothing to deposit, lend, borrow, liquidate, or auction. Do not send funds to anyone who announces a token sale under this name."
      }
    },
    "community": {
      "title": "Community",
      "nav": "Community",
      "lede": "A forum and a public repository. Not a grants round.",
      "talk": {
        "q": "Where do people talk?",
        "a": "On the community forum. Groups discuss real uses, running a node, and what to build next."
      },
      "grants": {
        "q": "Is there a grants program?",
        "a": "No token grants and no funding vote. Contribution is the ordinary open-source kind: read the code, file an issue, or send a patch."
      },
      "help": {
        "q": "Can you help a group go live?",
        "a": "Yes. The project is available for contracting for a local implementation. Use the email address in the site footer."
      }
    },
    "runs": {
      "title": "Where it runs",
      "nav": "Where it runs",
      "lede": "Civic votes are counted on Ethereum. There is no bridge between lending markets, because there are no lending markets.",
      "land": {
        "q": "Where do civic ballots land?",
        "a": "On the group's own L2, which brings them to one shared contract on Ethereum in batches, each with a proof. So the result outlives any single operator. It is not a general-purpose chain, and it does not bridge deposits."
      },
      "signal": {
        "q": "Where do token signals land?",
        "a": "On Ethereum mainnet only. That mode needs an Ethereum mainnet RPC. It does not use the civic L2."
      },
      "addresses": {
        "q": "Where is the contract?",
        "a": "One contract will serve everybody. It is not on Ethereum mainnet yet, because it has not been audited. Its address will be published on this page, in the README of the repository and in a signed release. Compare at least two of them before you believe an address."
      },
      "rebuild": {
        "q": "What if a node disappears?",
        "a": "Results that Ethereum has stay there. A vote that is going on can be continued by somebody else, with what is on Ethereum; only ballots that had not arrived there yet are lost. Polls are on the group's own server, so it should keep backups."
      }
    },
    "fits": {
      "title": "How it fits",
      "nav": "How it fits",
      "lede": "Many independent civic L2s. One shared contract on Ethereum.",
      "picture": {
        "q": "What is the large picture?",
        "a": "Anyone can run a civic L2, and there is no limit on how many exist. Each L2 can hold any number of elections. All of them bring their batches to one shared contract, where each L2 has a number of its own and none can touch another."
      },
      "inside": {
        "q": "What happens inside one L2?",
        "a": "Voters vote for free, on their own devices. The operator puts encrypted ballots into batches, adds them up, and proves that it did so rightly. Ethereum checks each proof and keeps the encrypted sums. After the end the guardians open only the total, and Ethereum checks that as well."
      },
      "drawing": {
        "q": "Where is the diagram?",
        "a": "The home page draws it: a macro view of many L2s, an L2 view of one election team, and the way of a ballot in a civic vote."
      }
    },
    "roadmap": {
      "title": "Roadmap",
      "nav": "Roadmap",
      "lede": "What is true today, and what a result will not start doing later.",
      "today": {
        "q": "What is true today?",
        "a": "You can install a node, set it up in the browser, and hold polls and civic votes with it, on a practice chain or a test network. On a test network every count can be proved; the practice chain takes the node's word. Nothing has been audited by others. Do not use it for a binding election today."
      },
      "proving": {
        "q": "What comes before a binding election?",
        "a": "An audit by professionals, the circuits first, and then the shared contract on Ethereum mainnet. Until then a node cannot choose mainnet for civic votes. No trusted-setup ceremony is needed: the proofs do without one."
      },
      "never": {
        "q": "What will a result not do?",
        "a": "It will not auto-execute. The tally is evidence. Acting on it stays with the people. The project will also not add a product token or a fee for voters."
      }
    },
    "builder": {
      "title": "Builder kit",
      "nav": "Builder kit",
      "lede": "The repository is the starter kit. Fork it, and keep the not-for-profit label.",
      "repo": {
        "q": "What is in the repository?",
        "a": "The node, the L2 operator, the prover, the contracts, and what runs on voters' devices, together, under AGPL-3.0-or-later. A group is not meant to depend on a vendor's private build. Fork it and keep the not-for-profit label."
      },
      "read": {
        "q": "What should I read first?",
        "a": "The README at the root of the repository, then the self-hosting guides. Every running node serves those guides at /docs."
      },
      "agpl": {
        "q": "What does AGPL ask of a host?",
        "a": "If you run a modified node as a network service, offer the corresponding source to the people who use that service."
      }
    }
  }
};
