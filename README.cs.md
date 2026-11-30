# vTerminal

Terminálové pracovní prostředí pro macOS pro jednoho vývojáře, který má rozpracovaných hodně
projektů a vedle sebe mu běží AI agenti pro programování (Claude Code, Codex…). Terminály,
soubory, náhledy a porovnání sdílejí v každé kartě jedno rozvržení podoken; každý terminál běží
v malé službě na pozadí, takže relace běží dál, i když zavřete okno nebo aplikace spadne.
vTerminal sám **nenavazuje žádná síťová spojení** — žádná telemetrie, žádné aktualizace, žádná
písma ani ikony z internetu.

![vTerminal — terminál, editor a průzkumník v jednom okně](docs/screenshots/polish/workbench-dark-cs.png)

![vTerminal — terminál, editor a průzkumník v jednom okně](docs/screenshots/polish/workbench-light-cs.png)

[English](README.md) · macOS 14+ na Apple Silicon · Electron 45 · verze 0.1.0

## Okno

```
┌──────────────┬───────────────────────────────────────────┬──────────────┐
│ PRACOVNÍ     │ LIŠTA KARET (karty aktivního prostoru)    │ PRŮZKUMNÍK   │
│ PROSTORY     ├───────────────────────────────────────────┤ (strom       │
│  └ karty     │ PODOKNA — rozvržení terminálů, editorů,   │  souborů)    │
│ lišta akcí   │ náhledů, porovnání, hledání               │              │
├──────────────┴───────────────────────────────────────────┴──────────────┤
│ STAVOVÝ ŘÁDEK: větev · pracovní složka · agenti · kurzor · kódování      │
└─────────────────────────────────────────────────────────────────────────┘
```

- **Levý postranní panel** — pracovní prostory (složka na tomto Macu nebo na serveru přes SSH)
  a jejich karty, každý jako kompaktně seskupený blok: jeden řádek na pracovní prostor — avatar
  a název v plné šířce — a za ním jen signály, které chtějí pozornost (stav připojení SSH, stav
  agentů). Větev gitu zůstává ve stavovém řádku a v záhlaví průzkumníku; Nastavení › Vzhled
  › „Zobrazovat git větev v seznamu pracovních prostorů“ vrátí stručnou větev a značku změn.
  Přetažením složky
  z Finderu přidáte pracovní prostor; karty lze přetahovat a přesouvat mezi prostory. Pod
  pracovními prostory jsou **Terminály** — terminály mimo pracovní prostory: **Nový terminál**
  (⇧⌘T, také v nabídce Soubor a v prázdném okně) hned otevře shell v domovské složce, ve složce
  aktivního pracovního prostoru nebo ve zvolené složce (Nastavení › Terminál). Jeho průzkumník
  nabízí „Otevřít tuto složku jako pracovní prostor“, čímž se terminál přesune do nového
  prostoru. Panel se dá sbalit na lištu ikon (⌘B).
- **Podokna** — každá karta je rozvržení podoken: rozdělit doprava ⌘D, dolů ⇧⌘D, přetažením
  podokna nebo položky doprostřed jiného podokna ji přidáte do něj, k okraji ho rozdělíte. Podokno
  drží několik položek s vlastními záložkami. Soubor se otevře vedle terminálu, pokud je místo,
  jinak v aktivním podokně; když na ⌘D nezbývá místo pro dvě podokna po 320 px, aplikace to řekne
  a nabídne „Přesto rozdělit“. Když se podokna nevejdou, plocha podoken se posouvá: aktivní
  podokno zůstává vždy celé vidět a okraje se skrytými podokny mají stín a tlačítko se šipkou. Rozdělit doprava,
  Rozdělit dolů a (se dvěma a více podokny) Zvětšit jsou na konci lišty karet. Podokno, které je
  v kartě samo, nemá záhlaví — pojmenuje ho karta a jeho vlastní ovládání (přepínač pohledů
  Markdownu, odznak agenta, nabídka „…“) je také na liště karet; v rozdělené kartě má každé
  podokno úzké záhlaví, za které ho lze poznat, přetáhnout a zavřít (Nastavení › Vzhled › Záhlaví
  podoken: Automaticky, Vždy, Vždy, kompaktní).
- **Pravý postranní panel** — průzkumník souborů pracovního prostoru (⌥⌘B zobrazí/skryje,
  ⇧⌘E do něj přesune fokus).
- **Vzhled** — oba postranní panely jsou v každém motivu o klidný stupeň tmavší (ve světlých
  motivech šedší) než pracovní plocha uprostřed; karty jsou od sebe oddělené a aktivní karta
  plynule přechází do svého obsahu; řádky mají při 13px textu dost vzduchu. Pravidla vzhledu
  jsou v [docs/DESIGN.md](docs/DESIGN.md).
- **Lišta akcí** — dole v panelu pracovních prostorů: Nastavení, Paleta příkazů, Přejít na
  soubor, Hledat v pracovním prostoru a přepínač světlého/tmavého vzhledu, každé tlačítko se
  zkratkou v popisku (v úzkém panelu se poslední schovají pod „…“; Nastavení › Vzhled › Rozvržení
  lištu skryje). Lišta karet má `+` pro novou kartu, a když se karty nevejdou, **Všechny karty**
  je vypíše.

## Co umí

- **Terminály** — xterm.js (WebGL, dokud je terminál vidět), truecolor, myš, vkládání v režimu
  bracketed paste, odkazy OSC 8, zápis do schránky přes OSC 52 (ve výchozím stavu se nejdřív
  zeptá; číst schránku programy nemohou nikdy), hledání (⌘F), ⌘-klik na URL i na
  `cesta:řádek:sloupec`, skoky mezi výzvami (⌘↑ / ⌘↓), restart po skončení (↩). Integrace
  s shellem pro zsh, bash a fish se zavádí bez zásahu do vašich konfiguračních souborů (OSC 7
  pracovní složka, OSC 133 značky výzev) a dá se vypnout.
- **Průzkumník** — líně načítaný virtualizovaný strom (i 10 000 položek ve složce zůstane
  plynulých), živé změny z jednoho sledování FSEvents na prostor, symbolické odkazy (značky,
  cykly, nefunkční odkazy), barvy podle gitu, výběr více položek, psaní pro skok, filtr, nový
  soubor / přejmenování / duplikace / přesun do koše, vyjmout / kopírovat / vložit (i s Finderem),
  přetahování uvnitř stromu, z Finderu a do něj, do terminálů (vloží cesty ošetřené pro shell)
  i do podoken; při kolizi názvů se zeptá Nahradit / Ponechat obě / Přeskočit; dlouhé kopírování
  ukazuje průběh a dá se zrušit; ⌘Z vrátí poslední přesun, přejmenování, vytvoření, přesun do koše
  nebo nahrazení.
- **Editor** — CodeMirror 6 s jazyky načítanými podle potřeby, hledání a nahrazování, přechod na
  řádek, více kurzorů, sbalování, zalamování. Ukládání je atomické a zachová práva, skupinu,
  rozšířené atributy i příznaky souboru (`hidden`, `nodump`); přes symbolické odkazy se zapisuje
  do cíle, soubory s pevnými odkazy se přepisují na místě; soubory jen pro čtení a neměnné
  (`chflags uchg`) odmítne se srozumitelnou zprávou. Zachová UTF-8 (s BOM i bez) a UTF-16 i konce
  řádků. Neuložený text přežije ukončení aplikace. Změnu souboru zvenčí čistý buffer tiše
  načte, u neuloženého nabídne Načíst znovu / Ponechat mé / Porovnat.
- **Markdown** — soubor Markdown je jedna položka se třemi pohledy, které se přepínají na místě
  v záhlaví jeho podokna (u podokna, které je v kartě samo, na konci lišty karet): Zdroj, Náhled, Vedle sebe (⇧⌘V přepíná zdroj ⇄ náhled, ⌥⌘V vedle
  sebe). Varianta GitHubu, sanitizovaný, místní obrázky, zvýrazněný kód, vykresluje se živě při
  psaní; ukládání, hledání, tečka neuložených změn i obnovení po ukončení fungují ve všech
  pohledech stejně. Nastavení › Editor › Soubory Markdown otevírat jako (výchozí Zdroj); každý
  soubor si pamatuje naposledy použitý pohled; průzkumník nabízí „Otevřít náhled“. **Náhledy**
  obrázků (přizpůsobit, 100 %, zoom) a PDF (virtualizované).
- **Porovnání** s `HEAD` vedle sebe nebo v jednom sloupci. **Hledání** v pracovním prostoru
  (⇧⌘F, ripgrep, průběžné výsledky, velká/malá písmena, celá slova, regulární výrazy, zahrnout /
  vynechat soubory), **rychlé otevření** (⌘P: soubory, nedávné soubory, karty, prostory,
  `:řádek`), **paleta příkazů** (⇧⌘P: všechny příkazy s jejich zkratkami).
- **Nastavení** (⌘, nebo ozubené kolečko) se otevře jako list přes okno — ne jako karta — a
  změny se projeví hned; Esc je zavře. `settings.json` lze upravit i ručně
  (příkaz „Otevřít settings.json“); neplatné hodnoty se vrátí na výchozí a aplikace to oznámí.
- **Velikost rozhraní** — text ve výchozím stavu 13 px ve vzdušných řádcích (stavový řádek
  13 px, nic pod 12 px při žádné velikosti),
  vedlejší text má ve všech 16 motivech kontrast aspoň 4,5 : 1. Nastavení › Vzhled › Velikost
  rozhraní (Malá / Výchozí / Velká nebo přesně v px) nebo Zobrazení › Zvětšit / Zmenšit rozhraní
  / Výchozí velikost rozhraní (⌃⌘= / ⌃⌘- / ⌃⌘0) mění text, ikony i ovládací prvky společně;
  ⌘= / ⌘- / ⌘0 mění jen text terminálu.
- **Využití (Claude Code, Codex)** — stavový řádek ukazuje u každého nástroje procenta
  pětihodinového a týdenního limitu (`Claude 5h 42 % · týden 18 %`, varovná barva od 80 %,
  výraznější od 95 %); po kliknutí podrobnosti (každé okno limitu s ukazatelem, časem obnovení
  a „stavem k“, včetně oken pro konkrétní model, když je Claude Code hlásí; pak tokeny: vstup /
  výstup / cache, podle modelu, dnes, posledních 7 dní). Procenta Codexu pocházejí z jeho souborů
  relací (`~/.codex/sessions`), tokeny Claude Code se odhadují z `~/.claude/projects`
  (respektuje `CLAUDE_CONFIG_DIR` a `CODEX_HOME`). Čtou se jen čísla a časy, nikdy obsah
  konverzací, a nic se nikam neposílá; soubory se čtou jen tehdy, když je položka vidět.
  V Nastavení › Agenti › Využití ji vypnete, případně jednotlivé nástroje, nebo zvolíte
  procenta / tokeny / skryto pro každý nástroj zvlášť.
- **Limity Claude Code (%), na výslovné přání** — Claude Code hlásí limity jen svému příkazu
  `statusLine`, proto je potřeba propojení. Volba Nastavení › Agenti › Využití › *Zobrazovat
  limity Claude Code (%)* (ve výchozím stavu vypnutá) mění v
  `<CLAUDE_CONFIG_DIR nebo ~/.claude>/settings.json` přesně jednu věc: klíč `statusLine` se
  stane `{ "type": "command", "command": "'…/vTerminal/usage/claude-status-hook.sh'" }` (další
  pole stávajícího objektu, např. `padding`, zůstanou; nejdřív vznikne záloha
  `settings.json.vterminal-<čas>.bak` vedle souboru, zápis je atomický, ostatní klíče i odsazení
  zůstanou a soubor, který není platný JSON, se nikdy nezmění). Malý `sh` hák uloží jen objekt
  `rate_limits` (procenta a časy obnovení) s časem zachycení do
  `~/Library/Application Support/vTerminal/usage/claude-limits.json` (práva 0600) a potom beze
  změny spustí váš dosavadní příkaz stavového řádku se stejným vstupem, takže stávající stavový
  řádek nebo hák jiné aplikace dál funguje. Vypnutí vrátí původní `statusLine` přesně (nebo klíč
  odstraní, pokud žádný nebyl); pokud jste `statusLine` mezitím změnili sami, vTerminal ho
  nechá být a řekne to. Bez propojení stavový řádek ukazuje odhad tokenů Claude Code a okno
  nabízí *Zobrazit limity v %…*. Pořád žádná síť; neukládá se obsah konverzací, složky, cesty
  ani náklady.

## Klávesové zkratky

Každý příkaz můžete přemapovat v Nastavení › Klávesové zkratky (kolize se zobrazí) a spustit
z palety příkazů. Výchozí zkratky:

<!-- shortcuts:start (generated by tests/unit/docs/readme.test.ts) -->

#### Aplikace

| Zkratka | Příkaz | Kde |
|---|---|---|
| `⌘,` | Nastavení… |  |
| `⌥⌘Q` | Ukončit vTerminal i všechny relace |  |
| `⌘Q` | Ukončit vTerminal |  |

#### Pracovní prostory

| Zkratka | Příkaz | Kde |
|---|---|---|
| `⌘O` | Otevřít složku jako pracovní prostor… |  |
| `⌃⌘]` | Další pracovní prostor |  |
| `⌃⌘[` | Předchozí pracovní prostor |  |
| `⌃1` | Přejít na pracovní prostor 1 |  |
| `⌃2` | Přejít na pracovní prostor 2 |  |
| `⌃3` | Přejít na pracovní prostor 3 |  |
| `⌃4` | Přejít na pracovní prostor 4 |  |
| `⌃5` | Přejít na pracovní prostor 5 |  |
| `⌃6` | Přejít na pracovní prostor 6 |  |
| `⌃7` | Přejít na pracovní prostor 7 |  |
| `⌃8` | Přejít na pracovní prostor 8 |  |
| `⌃9` | Přejít na pracovní prostor 9 |  |
| `⇧⌘O` | Připojit se k serveru SSH… |  |

#### Karty

| Zkratka | Příkaz | Kde |
|---|---|---|
| `⌘T` | Nová karta s terminálem |  |
| `⇧⌘W` | Zavřít kartu |  |
| `⇧⌘]` | Další karta |  |
| `⇧⌘[` | Předchozí karta |  |
| `⌘1` | Přejít na kartu 1 |  |
| `⌘2` | Přejít na kartu 2 |  |
| `⌘3` | Přejít na kartu 3 |  |
| `⌘4` | Přejít na kartu 4 |  |
| `⌘5` | Přejít na kartu 5 |  |
| `⌘6` | Přejít na kartu 6 |  |
| `⌘7` | Přejít na kartu 7 |  |
| `⌘8` | Přejít na kartu 8 |  |
| `⌘9` | Přejít na kartu 9 |  |

#### Podokna

| Zkratka | Příkaz | Kde |
|---|---|---|
| `⌘D` | Rozdělit vpravo |  |
| `⇧⌘D` | Rozdělit dolů |  |
| `⌘W` | Zavřít |  |
| `⌥⌘W` | Zavřít podokno |  |
| `⇧⌘↩` | Maximalizovat podokno |  |
| `⌃⇥` | Další položka v podokně |  |
| `⌃⇧⇥` | Předchozí položka v podokně |  |
| `⌥⌘←` | Přejít na podokno vlevo | více podoken |
| `⌥⌘→` | Přejít na podokno vpravo | více podoken |
| `⌥⌘↑` | Přejít na podokno nahoře | více podoken |
| `⌥⌘↓` | Přejít na podokno dole | více podoken |
| `⌃⌘←` | Posunout předěl doleva | více podoken |
| `⌃⌘→` | Posunout předěl doprava | více podoken |
| `⌃⌘↑` | Posunout předěl nahoru | více podoken |
| `⌃⌘↓` | Posunout předěl dolů | více podoken |

#### Průzkumník

| Zkratka | Příkaz | Kde |
|---|---|---|
| `⇧⌘E` | Přejít do průzkumníku |  |
| `⌥⌘N` | Nový soubor |  |
| `⇧⌘N` | Nová složka |  |
| `⌘↓` | Otevřít vybraný soubor | průzkumník |
| `⌘↩` | Otevřít vybraný soubor vedle | průzkumník |
| `⌘↑` | Vybrat nadřazenou složku | průzkumník |
| `↩` · `F2` | Přejmenovat | průzkumník |
| `⌘⌫` | Přesunout do koše | průzkumník |
| `⌘X` | Vyjmout soubory | průzkumník |
| `⌘C` | Kopírovat soubory | průzkumník |
| `⌘V` | Vložit soubory | průzkumník |
| `⌘A` | Vybrat všechny soubory | průzkumník |
| `⌥⌘C` | Kopírovat cestu | průzkumník |
| `⌥⇧⌘C` | Kopírovat relativní cestu | průzkumník |
| `⌘Z` | Vrátit operaci se soubory | průzkumník |
| `⌥⌘R` | Zobrazit ve Finderu | průzkumník |
| `⌥⌘F` | Filtrovat soubory |  |
| `⇧⌘.` | Zobrazovat skryté soubory |  |

#### Terminál

| Zkratka | Příkaz | Kde |
|---|---|---|
| `⇧⌘T` | Nový terminál |  |
| `⌘C` | Kopírovat | terminál |
| `⌘V` | Vložit | terminál |
| `⌘A` | Vybrat vše | terminál |
| `⌘K` | Vymazat | terminál |
| `⌘↑` | Předchozí výzva | terminál |
| `⌘↓` | Další výzva | terminál |
| `↩` | Restartovat relaci | ukončený terminál |

#### Hledání

| Zkratka | Příkaz | Kde |
|---|---|---|
| `⌘P` | Přejít na soubor… |  |
| `⇧⌘F` | Hledat v pracovním prostoru… |  |

#### Editor

| Zkratka | Příkaz | Kde |
|---|---|---|
| `⌘S` | Uložit | editor |
| `⌥⌘S` | Uložit vše |  |
| `⌃G` | Přejít na řádek… | editor |
| `⌥Z` | Zalamovat řádky | editor |
| `⇧⌘V` | Přepnout náhled Markdownu | editor |
| `⌥⌘V` | Markdown vedle sebe | editor |

#### Zobrazení

| Zkratka | Příkaz | Kde |
|---|---|---|
| `⌘B` | Zobrazit/skrýt panel pracovních prostorů |  |
| `⌥⌘B` | Zobrazit/skrýt průzkumník |  |
| `⌃0` | Přejít na pracovní prostory |  |
| `⌘⎋` | Přejít na aktivní podokno |  |
| `⌃⌘=` · `⌃⌘+` | Zvětšit rozhraní |  |
| `⌃⌘-` | Zmenšit rozhraní |  |
| `⌃⌘0` | Výchozí velikost rozhraní |  |
| `⌘=` · `⌘+` | Zvětšit text terminálu |  |
| `⌘-` | Zmenšit text terminálu |  |
| `⌘0` | Výchozí velikost textu terminálu |  |

#### Paleta příkazů

| Zkratka | Příkaz | Kde |
|---|---|---|
| `⇧⌘P` | Paleta příkazů… |  |

#### Agenti

| Zkratka | Příkaz | Kde |
|---|---|---|
| `⌥⌘A` | Přejít na dalšího čekajícího agenta |  |
| `⌥⇧⌘A` | Zobrazit agenty |  |

#### Úpravy

| Zkratka | Příkaz | Kde |
|---|---|---|
| `⌘F` | Najít… |  |
| `⌘G` | Najít další |  |
| `⇧⌘G` | Najít předchozí |  |
| `⌥⌘F` | Nahradit… | editor |

<!-- shortcuts:end -->

## Nastavení a motivy

16 vestavěných motivů (vTerminal Dark/Light, Catppuccin Mocha/Latte, Tokyo Night, Dracula, Nord,
Gruvbox Dark/Light, Solarized Dark/Light, One Dark, Rosé Pine/Dawn, GitHub Dark/Light), režim
„podle systému“ se zvlášť zvoleným světlým a tmavým motivem, vlastní motivy (duplikujte
libovolný motiv a upravte každou barvu s živým náhledem, import/export JSON, import motivů
Ghostty a souborů `.itermcolors` z iTerm2), barva zvýraznění, písma rozhraní a terminálu,
hustota, průsvitnost a krytí okna, umístění lišty karet, strany postranních panelů, styl
záhlaví podoken, ztlumení neaktivních podoken, posuvníky, minimální kontrast v terminálu.
Jazyk: podle systému, angličtina nebo čeština, přepíná se za běhu (i nabídky a oznámení).

## Pracovní prostory přes SSH

Pracovní prostor může být složka na serveru přes SSH (⇧⌘O). vTerminal spouští **systémový
`ssh`** s vaším `~/.ssh/config` (včetně `Include`, ProxyJump, agentů jako 1Password, certifikátů
a known_hosts), takže funguje vše, co umí OpenSSH. Přihlášení: první terminál otevře sdílené
spojení (ControlMaster); dotazy na heslo, heslo ke klíči nebo otisk serveru se objeví přímo v tom
terminálu a odpovíte na ně tam. vTerminal hesla ani klíče nevidí, neukládá a otisk serveru nikdy
sám nepřijme. Soubory (průzkumník, editor, náhledy, hledání, rychlé otevření, značky gitu) jdou
stejným spojením přes vlastního klienta SFTP (`ssh -s sftp`); git a ripgrep se spouštějí na
serveru, pokud tam jsou, jinak se použije `grep`/`find` a rozhraní to řekne.

Omezení: vzdálené složky se neaktualizují živě (SFTP změny nehlásí; obnoví se při návratu do okna,
po operacích vTerminalu a tlačítkem Obnovit); vzdálené shelly nemají integraci, takže sledování
pracovní složky a značky výzev fungují jen lokálně; mazání je nevratné (vždy se ptá); nahrávání
vždy kopíruje, nikdy nepřesouvá; SFTP nepřenese rozšířené atributy, ACL ani příznaky souborů.
Volitelně lze vzdálené shelly udržovat naživu ve vzdáleném `tmux`.

## Relace: co přežije co

Každý terminál běží ve **vtermd**, malé službě na pozadí (na oficiálním Node.js, které si
aplikace přibaluje, socket `0600` ve složce `0700`, kontrola uživatele na druhé straně). Drží si neviditelnou
kopii každého terminálu, takže po připojení ukáže přesně tu obrazovku a historii výstupu.

| Událost | Co se stane |
|---|---|
| Ukončení aplikace (výchozí „ponechat relace spuštěné“) | Procesy běží dál; další spuštění se ke všem terminálům znovu připojí („stále běží — znovu připojeno“). „Zeptat se“ a „Ukončit všechny relace“ jsou volby v nastavení; ⌥⌘Q aplikaci ukončí i s relacemi. |
| Pád aplikace nebo okna | Služby se to netýká; aplikace se po spuštění znovu připojí. |
| Ztracené rozvržení (pád před uložením, nečitelný `state.json`) | Relace se nikdy neukončí bez vašeho vědomí: objeví se v pracovním prostoru **Obnovené relace** (jen terminály, žádná složka; relace SSH v prostoru pro každý server zvlášť, pořád na tom serveru). |
| Restart / odhlášení | Procesy skončí. Snímky (ukládané po výstupu, při vypnutí a při nečinném ukončení) vrátí každý terminál do jeho poslední složky s historií výstupu nad oddělovačem „relace obnovena“. |
| Zavření karty nebo podokna | Vždy ukončí jeho relace (pokud běží jiný program než shell, nejdřív se zeptá). |

Stejně se uchovává i neuložený text v editoru. Služba se sama ukončí 30 s poté, co nemá žádnou
relaci ani klienta.

## Přehled o agentech

vTerminal pozná relace agentů (Claude Code, Codex, Gemini, aider, opencode — seznam je
v nastavení) a stav **pracuje / čeká na vstup / hotovo** ukazuje na podokně, kartě, v postranním
panelu a na ikoně v Docku (počet čekajících). ⌥⌘A přeskočí na další čekající relaci; seznam ve
stavovém řádku ukáže čekající a nedávno dokončené. Když začne čekat nebo skončí relace, na kterou
se zrovna nedíváte, nebo doběhne dlouhý příkaz, přijde oznámení macOS; kliknutím se přesunete
přímo do toho podokna.

Jak: nejdřív podle toho, co program sám hlásí — protokol stavu Claude Code (OSC 7501, na který
vTerminal odpovídá, aby Claude Code svůj stav hlásil), oznámení OSC 9 / 777 / 99 a zvonek — pak
podle názvu procesu v popředí a aktivity výstupu („čeká“ po chvíli ticha). U SSH platí jen
signály ze samotného výstupu (program v popředí na serveru není znám). Omezení: Codex žádný
protokol stavu nemluví (jen heuristiky); skutečná CLI byla pozorována jen u jejich úvodních
dialogů, ostatní stavy stojí na zdokumentovaném protokolu a heuristikách.

## Soukromí

- **Žádná síť.** vTerminal sám neodesílá žádné požadavky a neotevírá žádná spojení: žádná
  telemetrie, hlášení pádů, kontrola aktualizací, vzdálená písma, CDN ani stahování slovníků.
  Jak je to zajištěno: síťové služby Chromia na pozadí, aktualizace komponent a podobné služby
  jsou vypnuté; každý požadavek okna, který nesměřuje na vlastní protokol aplikace, se zruší;
  přísná CSP; žádný vzdálený obsah, `webview`, navigace ani `window.open`; všechny žádosti
  o oprávnění se zamítnou. Jak je to otestováno: end-to-end test projde celou relaci (terminály,
  rozdělení, nastavení, paleta, hledání) se zapnutým síťovým logem Chromia a s `lsof` nad všemi
  procesy aplikace i služby a vyžaduje, aby v logu nebylo nic kromě kontrolní sondy a jedinými
  sockety byl port testovacího ovladače na loopbacku.
- Vaše shelly, `ssh`, `git` a programy spuštěné v terminálech síť samozřejmě používají jako
  vždy — to je vaše činnost, ne aplikace.
- **Co se kam ukládá** — vše do `~/Library/Application Support/vTerminal/`: `settings.json`
  (nastavení, upravitelné ručně), `state.json` (pracovní prostory, karty, rozvržení, velikost okna
  a panelů, rozbalené složky, nedávné soubory), `sessions/` (snímky terminálů: obrazovka a historie
  výstupu, tedy cokoli, co vaše terminály zobrazily), `backups/` (neuložený text editoru),
  `grants.json` (soubory mimo pracovní prostory, které jste záměrně otevřeli),
  `session-origins.json` (server a složka každé relace SSH), `replace-journal.json` (rozpracovaná
  nahrazení přes SFTP), `logs/` (místní logy s omezenou velikostí), `run/` (sockety), `Chromium/`
  (data vykreslovacího jádra). Nic z toho Mac neopouští.

## Bezpečnostní model (stručně)

- **Okno aplikace**: sandbox, izolace kontextu, žádný Node, přísná CSP, úzké ověřované IPC (každý
  argument se kontroluje podle schématu, ověřuje se i odesílatel). Náhledy Markdownu a HTML jsou
  sanitizované a nemohou spouštět skripty ani načítat vzdálené zdroje.
- **Přístup k cestám**: každá operace se soubory, kterou hlavní proces provede pro okno, musí být
  taková, o kterou jste požádali — uvnitř složky pracovního prostoru (změny jen přes její skutečnou
  cestu, nikdy přes symbolický odkaz mířící ven), nebo soubor, který se k hlavnímu procesu dostal
  důvěryhodnou cestou (přetažení z Finderu, schránka Finderu, ⌘-kliknutá cesta v terminálu,
  kterou hlavní proces ověřil). Text vypsaný programy, Markdown z repozitáře ani výpisy ze serveru
  ho jinam nasměrovat nemohou. Domovskou složku nebo celý disk lze otevřít jako pracovní prostor,
  ale aplikace se jednou zeptá a vysvětlí, co to znamená.
- **Schránka**: programy do ní smějí zapisovat (OSC 52) jen z terminálu s fokusem a ve výchozím
  stavu po dotazu; číst z ní nemohou. Vkládaný text se zbaví řídicích znaků a vložení více řádků
  se potvrzuje.
- **Pojistky Electronu**: vydávané sestavení má vypnutou pojistku inspektoru Node, běží s tvrzeným
  runtimem a dvěma oprávněními (JIT a nepodepsané knihovny kvůli nativním modulům podepsaným
  ad hoc); `NODE_OPTIONS` je vypnuté. Vypnuté je i `runAsNode`: služba relací běží na vlastním
  přibaleném Node.js (oficiální sestavení s pevnou verzí a SHA-256, podepsané s tvrzeným
  runtimem), takže `ELECTRON_RUN_AS_NODE=1 vTerminal -e …` jen spustí aplikaci a žádný skript
  neprovede. Samotná služba relací startuje s minimálním prostředím (bez `NODE_*`, `OPENSSL_*`,
  `SSL_CERT_*` apod.) a bez konfigurace OpenSSL; vaše shelly přitom dostanou celé vaše prostředí.
  Aplikace odmítne start s přepínači, které vypínají sandbox Chromia nebo spouštějí jeho pomocné
  procesy přes jiný program.
- **Volání gitu**, která dělá aplikace sama (větev, stav, verze souboru v HEAD), nikdy nespustí
  program, který si zvolí repozitář: žádný fsmonitor, hooky, filtry z konfigurace repozitáře ani
  procházení submodulů, žádné dotahování chybějících objektů, žádný síťový přenos a žádné
  proměnné `GIT_*`, se kterými byla aplikace spuštěna.
- **Před čím to nechrání: před jinými programy, které běží pod vaším účtem.** Jako každý
  terminál spouští vTerminal to, co se jeho shellům řekne, a říct mu to může kterýkoli program
  běžící pod vaším uživatelem: úpravou `~/.zshrc`, souborů `settings.json` či `state.json`
  vTerminalu, nebo žádostí na službu relací, ať spustí nějaký program (její socket přijme jen
  procesy vašeho uživatele, ale všechny). macOS takový program připíše vTerminalu. **Oprávnění
  soukromí, která vTerminalu udělíte (Soubory a složky, Plný přístup k disku…), tak má fakticky
  k dispozici každý proces běžící pod vaším uživatelem** — přesně jako u Terminálu, iTerm2
  a dalších terminálových aplikací. Plný přístup k disku vTerminalu nedávejte, pokud ho
  opravdu nepotřebujete; když se macOS zeptá, povolte raději jednotlivé složky.

## Sestavení, testy, balíček, instalace

Potřebujete macOS 14+ na Apple Silicon, Node.js 24, Xcode Command Line Tools (kvůli dvěma
nativním modulům) a git. Instalace závislostí jednou potřebuje síť (npm, binárka Electronu),
stejně jako první `npm run package` (Node.js pro službu relací s pevnou verzí, ověřený podle
SHA-256 a uložený do mezipaměti); aplikace samotná nikdy.

```sh
git clone <tento repozitář> vterminal && cd vterminal
npm ci                 # závislosti, binárka Electronu, nativní modul (vtnative)
npm run dev            # spuštění ze zdrojových kódů (vlastní data: ~/Library/Application Support/vTerminal-dev)
npm run check          # typy + lint + unit/integrační testy + sestavení + end-to-end testy
npm run package        # dist/mac-arm64/vTerminal.app (k vydání) a testovací sestavení
npm run smoke          # otestuje obě zabalená sestavení
npm run perf           # výkonnostní limity na zabalených sestaveních (viz níže)
ditto dist/mac-arm64/vTerminal.app /Applications/vTerminal.app   # instalace
```

`npm run build`, `dev` i `test` nativní modul samy znovu sestaví, když se změnily jeho zdroje.
`npm run dev` má vlastní složku s daty aplikace i vlastní službu relací, takže spuštění ze
zdrojových kódů nikdy nesáhne na nainstalovanou aplikaci (ani nepřevezme její službu relací);
složku s daty lze zvolit i výslovně přes `VTERM_HOME=<složka>`. Testy se nikdy nedotknou vašich
skutečných dat: každý běh má dočasnou složku aplikace, vlastní službu relací i vlastní SSH server
na localhostu a kontroluje, že po něm nezůstal žádný proces.

## Odinstalace

1. Ukončete službu relací i její terminály: ve vTerminalu zvolte **vTerminal › Ukončit vTerminal
   i všechny relace**. (Pokud relace necháváte běžet, zůstane služba `vtermd` po ukončení
   aplikace na pozadí — právě díky ní terminály přežijí; sama skončí 30 s poté, co zmizí její
   poslední relace i klient. Bez aplikace ji ukončí `pkill -f vtermd`, a s ní i její shelly.)
2. Smažte aplikaci: `/Applications/vTerminal.app`.
3. Pokud data nechcete ponechat, smažte `~/Library/Application Support/vTerminal/` (nastavení,
   pracovní prostory, snímky terminálů, neuložený text editoru, logy, sockety, data
   vykreslovacího jádra — viz Soukromí výše) a `~/Library/Preferences/dev.vterminal.app.plist`
   (předvolby oken, které macOS vede pro každou aplikaci). Nic dalšího vTerminal neinstaluje:
   žádné položky po přihlášení, launch agenty, pomocné programy, úpravy konfigurace shellu ani
   soubory jinde.
4. Pokud jste zapnuli *Zobrazovat limity Claude Code (%)*, nejdřív to v Nastavení › Agenti ›
   Využití vypněte: tím se váš dosavadní `statusLine` Claude Code vrátí přesně. Jinak
   `~/.claude/settings.json` dál ukazuje na soubor háku z kroku 3 (který pak neexistuje; Claude
   Code jen ukáže prázdný stavový řádek) a původní příkaz můžete vrátit ručně ze zálohy
   `settings.json.vterminal-*.bak`.
5. Případně v **Nastavení systému › Soukromí a zabezpečení** odeberte, co jste mu povolili
   (Soubory a složky, Plný přístup k disku, Oznámení), nebo spusťte
   `tccutil reset All dev.vterminal.app`.

## Výkon

Měřeno pomocí `npm run perf` na zabaleném sestavení (Apple M1 Max, 64 GB, macOS 26.2); limity ze specifikace
test ověřuje.

<!-- perf:start -->
Změřeno 29. 11. 2026 (průměrná zátěž ≈ 11–20 kvůli jiné práci na stroji; na klidném stroji
bývají čísla nižší):

| Měření | Výsledek | Limit |
|---|---|---|
| Studený start → první výzva připravená, sestavení k vydání (medián z 5, pokaždé nová data aplikace i služba relací) | 563 ms | ≤ 800 ms |
| Totéž, testovací sestavení | 552 ms | ≤ 800 ms |
| První spuštění čerstvě sestavené nebo znovu podepsané kopie (jednou: macOS ověřuje nový podpis) | ≈ 2,3 s | jen se hlásí |
| Zobrazení okna → viditelný terminál znovu připojen | 37 ms | — |
| Znovupřipojení k 10 běžícím relacím | 400–430 ms | ≤ 500 ms |
| Stisk klávesy → znak na obrazovce (medián) | 6,3 ms | ≤ 1 snímek v našem kódu |
| První ⇧⌘P (stisk → paleta na obrazovce) | 15 ms | < 100 ms |
| Paměť (fyzická stopa, jako sloupec Paměť v Monitoru činnosti), 1 pracovní prostor s 1 terminálem, všechny procesy | ≈ 230 MB | ≤ 350 MB |
| Paměť navíc na každý terminál na pozadí (ustálená) | 1,8 MB | ≤ 8 MB |
| CPU v nečinnosti, aplikace / služba relací | 0,1 % / 0 % | < 0,5 % |
| `cat` 100 MB: ⌃C → výstup se zastaví / výzva zpět | 8–19 ms / 10–25 ms | ≤ 200 ms |
| Počáteční JavaScript okna (před líně načítanými částmi) | 436 KiB | limit testu 480 KiB |
<!-- perf:end -->

## Známá omezení

- Neautomatizováno (testy to neumějí ovládat): skutečné přetahování z Finderu a do něj
  (simulováno skutečnými soubory a skutečnými událostmi přetažení), pouštění na ikonu v Docku,
  nativní tlačítka okna, oprávnění k oznámením (macOS se zeptá jednou; vTerminal nepozná, že jste
  je zamítli), zadávání přes IME, VoiceOver, vykreslování znaků ve WebGL (testy čtou DOM
  renderer).
- Stavy skutečných CLI `claude` a `codex` byly zachyceny jen u jejich úvodních dialogů; ostatní
  stavy stojí na zdokumentovaném protokolu a heuristikách. Codex: jen heuristiky.
- Integrace s shellem: v bashi 3.2 z macOS nedostane značky příkazový řádek, který je jen
  subshell (`( … )`; bash pro něj nespouští DEBUG trap), a klávesová zkratka `bind -x` se počítá
  jako začátek příkazu (bash 3.2 neoznamuje, že zkratka běží); `PROMPT_COMMAND` exportovaný
  přihlašovacími soubory bashe zůstane v daném shellu (nepředává se programům v něm spuštěným,
  nesl by háčky aplikace vTerminal); po `exec zsh` nebo `exec bash` v terminálu nemá nový shell
  integraci (bez značek výzev, složka se zjišťuje i bez ní) — otevřete raději novou kartu;
  vzdálené shelly integraci nemají.
- Značky výzev (⌘↑ / ⌘↓) nejsou součástí snímků relací: po znovupřipojení — a když se první výzva
  nového terminálu vypsala dřív, než se k němu okno připojilo — jsou označené jen další výzvy. Hloubka historie výstupu v okně může být po mnoha změnách velikosti během velkého výstupu
  menší než ve službě (obrazovka sama sedí).
- Automatické testy kompatibility terminálu pokrývají vim, less, nano (macOS dodává UW PICO), top,
  man a `git log`; htop a tmux pokryté nejsou. Protokol klávesnice kitty není nabízen (xterm.js 6
  ho neumí).
- Oprávnění soukromí v macOS (Soubory a složky…) jsou vázaná na podpis: sestavení podepsané ad hoc
  má s každým sestavením novou identitu, takže se macOS po přeinstalování zeptá znovu.
- První spuštění čerstvě sestavené nebo nainstalované kopie je pomalejší (macOS jednou ověřuje
  nový podpis); viz Výkon.
- Proces GPU v Chromiu vrací paměť uvolněných kontextů WebGL jen pomalu.
- SSH: viz omezení výše; u serverů jen s heslem a vyčerpaným `MaxSessions` v sshd není přístup
  k souborům přes sdílené spojení dostupný, dokud se relace neuvolní. Relace SSH spuštěné
  sestaveními vTerminalu 0.1 před tímto vydáním nelze z „Obnovených relací“ znovu spustit (jejich
  server nebyl zaznamenán).
- Místní nahrazení přerušené pádem nebo výpadkem proudu nechá originál v koši.
- V této verzi záměrně není: pomocník pro příkazovou řádku `vterm`, ukazatel „běží N min“ u
  podokna a obousměrná synchronizace posunu mezi editorem a náhledem Markdownu (funguje jen
  jedním směrem, z editoru do náhledu).

## Licence

MIT — viz [LICENSE](LICENSE).
