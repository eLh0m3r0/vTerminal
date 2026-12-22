# vTerminal

**Terminálové pracovní prostředí pro macOS, ve kterém vedle sebe běží spousta projektů i AI
agentů pro programování — relace přežijí zavření okna a aplikace sama nenavazuje žádná síťová
spojení kromě kontroly aktualizací, kterou lze vypnout.**

[![CI](https://github.com/eLh0m3r0/vTerminal/actions/workflows/ci.yml/badge.svg)](https://github.com/eLh0m3r0/vTerminal/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/eLh0m3r0/vTerminal)](https://github.com/eLh0m3r0/vTerminal/releases/latest)
[![License: MIT](https://img.shields.io/github/license/eLh0m3r0/vTerminal)](LICENSE)
![Platforma: macOS 14+ na Apple Silicon](https://img.shields.io/badge/platform-macOS%2014%2B%20%C2%B7%20Apple%20silicon-lightgrey)

[English](README.md)

![vTerminal: vlevo pracovní prostory, uprostřed tři terminály a editor, vpravo průzkumník souborů, ve stavovém řádku využití Claude Code a Codexu](docs/images/workbench-dark-cs.png)

vTerminal skládá terminály, soubory, náhledy Markdownu a porovnání do jednoho rozvržení podoken
v každé kartě a karty seskupuje do pracovních prostorů (složka na tomto Macu nebo na serveru přes
SSH). Každý terminál žije v malé službě na pozadí, takže zavření okna, ukončení aplikace ani pád
neukončí běžícího agenta nebo build. Je postavený na Electronu, xterm.js a CodeMirroru, napsaný
ve striktním TypeScriptu a otestovaný od začátku do konce.

## Proč

- **Soukromí už z principu.** Jediné požadavky, které vTerminal sám posílá, jsou kontroly
  aktualizací, které se ptají GitHub Releases na novější verzi (Nastavení › Obecné › Aktualizace;
  lze je vypnout): žádná telemetrie, hlášení pádů, písma z internetu ani CDN. Síťové služby
  Chromia na pozadí a aktualizace jeho komponent jsou vypnuté, každý požadavek rendereru mimo
  vlastní protokol aplikace se zruší, CSP začíná na `default-src 'none'` a každá žádost
  o oprávnění se zamítne. End-to-end test projde celou relaci se zapnutým síťovým logem Chromia
  a s `lsof` na všech procesech aplikace a selže na čemkoli kromě testovacího provozu na
  loopbacku. ([Bezpečnostní model](#bezpečnostní-model))
- **Relace přežijí okno.** Shelly běží ve `vtermd`, službě relací, která si o každém terminálu
  drží neviditelnou kopii. Po ukončení, pádu nebo znovunačtení se každý terminál znovu připojí
  s přesně stejnou obrazovkou a historií výstupu; po restartu Macu se vrátí ve své poslední
  složce se starým výstupem nad oddělovačem „relace obnovena“.
- **Agenti vedle sebe.** vTerminal pozná relace Claude Code, Codexu, Gemini, aideru a opencode
  a ukazuje _pracuje / čeká na vstup / hotovo_ na podokně, kartě, v postranním panelu i v Docku;
  ⌥⌘A skočí na dalšího agenta, který čeká. Stavový řádek ukazuje limity využití Claude Code
  a Codexu, načtené jen z jejich místních souborů.

## Prohlídka

<!-- prettier-ignore -->
| | |
|---|---|
| ![Zdroj a vykreslený náhled Markdownu vedle sebe, průzkumník se stavem gitu](docs/images/markdown-cs.png) | ![Okno využití: pětihodinový a týdenní limit s ukazatelem rovnoměrného tempa pro Claude Code a Codex](docs/images/usage-cs.png) |
| **Průzkumník, editor, Markdown.** Líně načítaný, virtualizovaný strom souborů s barvami gitu, přetahování z Finderu i do něj, krok zpět; CodeMirror 6 s atomickým ukládáním, které zachová oprávnění, rozšířené atributy i příznaky souborů; Markdown jako zdroj, náhled nebo obojí. | **Využití na první pohled.** Pětihodinový a týdenní limit Claude Code a Codexu s ukazatelem rovnoměrného tempa a odhadem, z místních souborů obou nástrojů. Žádný účet, žádný požadavek. |
| ![Nastavení jako list nad oknem: velikost rozhraní a vestavěné motivy](docs/images/settings-cs.png) | ![Pracovní prostor přes SSH: vzdálený shell vedle vzdáleného souboru otevřeného přes SFTP, se vzdáleným průzkumníkem](docs/images/ssh-cs.png) |
| **Nastavení a motivy.** Nastavení se otevře jako list nad oknem a změny platí hned; 16 vestavěných motivů, vlastní motivy s živým náhledem, import motivů z Ghostty a iTerm2, každá zkratka jde přemapovat. | **Pracovní prostory přes SSH.** Systémový `ssh` s vaší konfigurací; soubory jdou stejným spojením přes vlastního klienta SFTP. vTerminal nikdy nevidí heslo ani klíč. |

Totéž okno ve světlém motivu:

![Pracovní plocha v motivu vTerminal Light](docs/images/workbench-light-cs.png)

### Co umí

- **Terminály** — xterm.js s WebGL, dokud je terminál vidět, truecolor, myš, bracketed paste,
  odkazy OSC 8, zápis do schránky přes OSC 52 (nejdřív se zeptá; číst ji nejde nikdy), hledání,
  ⌘-klik na URL i na `cesta:řádek:sloupec`, skoky mezi výzvami (⌘↑ / ⌘↓). Integrace pro zsh,
  bash a fish se vkládá, aniž by sahala na vaše dotfiles.
- **Uložené příkazy** — příkaz, který píšete pořád dokola (`ssh -t server 'tmux new -As …'`),
  si uložíte pod názvem a spustíte jedinou akcí: z palety příkazů, z nabídky vedle + na liště
  karet nebo vlastní zkratkou. Spustí se přesně tak, jak je napsaný, ve vašem přihlašovacím shellu,
  v nové kartě, v rozdělení nebo v terminálu v popředí, ve složce podle vaší volby; Nastavení ›
  Uložené příkazy.
- **Rozdělení čehokoli** — každá karta je rozvržení terminálů, editorů, náhledů, porovnání
  a výsledků hledání; podokna i soubory přetáhnete doprostřed podokna (přidat) nebo k jeho
  okraji (rozdělit).
- **Průzkumník** — jeden FSEvents watcher na pracovní prostor, symbolické odkazy (značky,
  cykly, rozbité odkazy), vícenásobný výběr, vyjmout / kopírovat / vložit i s Finderem, konflikty
  s volbou Nahradit / Ponechat obě / Přeskočit, zrušitelné kopírování s průběhem, ⌘Z pro
  poslední přesun, přejmenování, vytvoření, přesun do koše nebo nahrazení.
- **Editor a náhledy** — CodeMirror 6 s líně načítanými jazyky; UTF-8 / UTF-16 i konce řádků
  se zachovají; neuložený text přežije ukončení; změny na disku se v neupravených souborech
  načtou samy, v upravených nabídnou Načíst / Ponechat / Porovnat. Obrázky, PDF, porovnání
  s `HEAD`.
- **Hledání** — hledání v pracovním prostoru přes ripgrep (průběžné výsledky, regulární výrazy,
  zahrnout / vyloučit), rychlé otevření (⌘P), paleta příkazů se všemi příkazy a jejich zkratkami
  (⇧⌘P).
- **Přehled o agentech** — nejdřív signály, které program posílá sám (Program Status Protocol
  Claude Code, oznámení OSC 9 / 777 / 99, zvonek), potom heuristika podle procesu v popředí
  a aktivity výstupu; oznámení macOS pro relace, na které se zrovna nedíváte.
- **Čeština a angličtina**, přepínané za běhu, včetně nabídek a oznámení.

<!-- install:start -->

### Stažení

Stáhněte `vTerminal-<verze>-mac-arm64.zip` z
[poslední verze](https://github.com/eLh0m3r0/vTerminal/releases/latest) (Apple Silicon,
macOS 14 nebo novější). U každé verze je uvedený i SHA-256 archivu; ověříte ho příkazem
`shasum -a 256 vTerminal-*-mac-arm64.zip`.

1. Archiv rozbalte a `vTerminal.app` přesuňte do `/Applications` (Aplikace).
2. Otevřete ji. Sestavení je podepsané vlastním certifikátem vTerminalu, ale **není
   notarizované** (nestojí za ním Apple Developer ID), takže macOS první spuštění odmítne.
   Varování zavřete, aniž byste aplikaci přesunuli do koše.
3. Otevřete **Nastavení systému › Soukromí a zabezpečení**, sjeďte dolů ke zprávě o vTerminalu,
   klikněte na **Přesto otevřít** a v následujícím varování zvolte **Otevřít** (macOS se může
   zeptat na heslo). Od té chvíle se vTerminal otevírá jako každá jiná aplikace.

Druhá možnost: odstraňte atribut karantény, který přidalo stažení, a aplikaci pak otevřete
obvyklým způsobem:

```sh
xattr -dr com.apple.quarantine /Applications/vTerminal.app
```

Obojí dělejte jen u stažené kopie, které věříte — například takové, jejíž kontrolní součet
odpovídá údaji u verze.

### Aktualizace

vTerminal se aktualizuje sám: při spuštění a pak každé čtyři hodiny se podívá do GitHub
Releases, novou verzi stáhne na pozadí a nainstaluje ji, až aplikaci ukončíte — nebo hned tlačítkem
**Restartovat a aktualizovat** v oznámení, v nabídce vTerminal nebo v Nastavení › Obecné ›
Aktualizace (tam je i **Vyhledat aktualizace…** a přepínač, který automatické aktualizace vypne).
Terminály restart přečkají; když nová verze najde ještě běžící službu relací staré verze, nabídne
její restart — **Teď ne** nechá programy v terminálech běžet. Aktualizace se nainstaluje, jen
když je podepsaná stejným certifikátem jako aplikace.

**Přechod z verze 0.2.0 a starších:** ty byly podepsané jen ad hoc a samy se aktualizovat neumí.
Novou verzi jednou nainstalujte ručně podle postupu výše (ukončete vTerminal a aplikaci nahraďte);
dál už se aktualizace instalují samy.

<!-- install:end -->

## Klávesové zkratky

Všechno je příkaz: najdete ho v paletě příkazů (⇧⌘P) i v nabídkách a v Nastavení › Klávesové
zkratky ho můžete přemapovat (konflikty se ukážou). Ty nejdůležitější:

| Zkratka      | Příkaz                                                                |
| ------------ | --------------------------------------------------------------------- |
| `⌘D` / `⇧⌘D` | Rozdělit doprava / dolů                                               |
| `⌘T` / `⇧⌘T` | Nová karta s terminálem / nový terminál mimo pracovní prostor         |
| `⌘O` / `⇧⌘O` | Otevřít složku / připojit se k serveru přes SSH jako pracovní prostor |
| `⌘P` / `⇧⌘F` | Přejít na soubor / hledat v pracovním prostoru                        |
| `⇧⌘P`        | Paleta příkazů                                                        |
| `⌥⌘A`        | Přejít na dalšího čekajícího agenta                                   |
| `⌘B` / `⌥⌘B` | Zobrazit/skrýt panel pracovních prostorů / průzkumník                 |
| `⌘,`         | Nastavení                                                             |

<details>
<summary>Všechny výchozí zkratky (generované z registru příkazů)</summary>

<!-- prettier-ignore-start -->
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
<!-- prettier-ignore-end -->

</details>

## Jak to funguje

```mermaid
flowchart LR
  subgraph app["vTerminal.app (Electron)"]
    R["Renderer<br/>React · xterm.js · CodeMirror<br/>v sandboxu, bez Node"]
    P["Preload<br/>typovaný most"]
    M["Hlavní proces<br/>IPC · soubory · git · hledání<br/>nastavení · SSH / SFTP"]
    R <--> P <--> M
  end
  D["služba relací vtermd<br/>přibalený Node.js<br/>neviditelný terminál pro každou relaci"]
  S["shelly a agenti<br/>(PTY)"]
  H["servery SSH<br/>systémový ssh · SFTP"]
  M <-->|"unixový socket 0600<br/>rámcový protokol"| D
  D --- S
  M --- H
```

Renderer je webová stránka v sandboxu, která smí volat jen úzké rozhraní IPC se schématy pro
každý argument. Každou operaci se soubory dělá hlavní proces a každou cestu porovná s tím, co
uživatel otevřel. Terminály v aplikaci vůbec nežijí: PTY vlastní `vtermd`, samostatná služba na
vlastním přibaleném Node.js, která si pro každou relaci drží neviditelný xterm.js — jakékoli
okno se tak může kdykoli připojit, dostat přesný snímek a po něm živý proud výstupu. Výstup má
řízení toku od začátku do konce, takže ani `cat` stomegabajtového souboru okno nezasekne a ⌃C
reaguje.

Celý obraz — procesy, cesta stisku klávesy a znovupřipojení, model přístupu k souborům,
ukládání stavu a strategie testů — je v [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (anglicky);
vizuální systém v [docs/DESIGN.md](docs/DESIGN.md) a požadavky na produkt v
[docs/SPEC.md](docs/SPEC.md).

### Relace: co přežije co

| Událost                                                        | Co se stane                                                                                                                                                                                             |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ukončení aplikace (výchozí „ponechat relace spuštěné“)         | Procesy běží dál; další spuštění se ke všem terminálům znovu připojí („stále běží — znovu připojeno“). „Zeptat se“ a „Ukončit všechny relace“ jsou volby v nastavení; ⌥⌘Q aplikaci ukončí i s relacemi. |
| Pád aplikace nebo okna                                         | Služby se to netýká; aplikace se po dalším spuštění znovu připojí.                                                                                                                                      |
| Ztracené rozvržení (pád před uložením, nečitelný `state.json`) | Relace se nikdy neukončí za vašimi zády: objeví se v pracovním prostoru **Obnovené relace**.                                                                                                            |
| Restart nebo odhlášení                                         | Procesy skončí. Snímky vrátí každý terminál do jeho poslední složky s historií výstupu nad oddělovačem „relace obnovena“.                                                                               |
| Zavření karty nebo podokna                                     | Ukončí jeho relace (zeptá se, pokud běží jiný program než shell).                                                                                                                                       |

Služba se sama ukončí 30 s poté, co zmizí poslední relace i poslední klient.

## Bezpečnostní model

- **Renderer**: `sandbox`, izolace kontextu, žádný Node, přísná CSP, žádný vzdálený obsah,
  `webview`, navigace ani `window.open`; každý argument IPC se ověřuje proti schématu a kontroluje
  se odesílatel. Náhledy Markdownu a HTML jsou ošetřené a nemohou spouštět skripty ani načítat
  vzdálené zdroje.
- **Přístup k souborům**: každá operace, kterou hlavní proces pro okno provede, musí být taková,
  o jakou jste požádali — uvnitř složky pracovního prostoru (změny jen přes její skutečnou
  cestu, nikdy přes symbolický odkaz, který z ní vede ven), nebo soubor, který se k hlavnímu
  procesu dostal důvěryhodnou cestou (přetažení z Finderu, schránka Finderu, ⌘-kliknutá cesta
  v terminálu, kterou ověřil). Text, který vypisují programy, Markdown z repozitáře ani vzdálené
  výpisy ho jinam nedovedou.
- **Schránka**: programy do ní smí zapisovat (OSC 52) jen z terminálu s fokusem a po dotazu;
  číst ji nejde nikdy. Vkládaný text se zbaví řídicích znaků, víceřádkové vložení je třeba
  potvrdit.
- **Služba relací**: socket `0600` ve složce `0700`, uživatel na druhé straně se ověřuje přes
  `getpeereid`; startuje s minimálním prostředím a bez konfigurace OpenSSL, vaše shelly ale
  dostanou celé vaše prostředí.
- **Pojistky Electronu a podpis**: `runAsNode`, `NODE_OPTIONS` i inspektor Node jsou ve vydaném
  sestavení vypnuté; ověřování integrity ASAR je zapnuté; hardened runtime se dvěma oprávněními
  (JIT a načtení nativních modulů podepsaných bez Apple Team ID). Aplikace se odmítne spustit
  s přepínači, které vypínají sandbox Chromia.
- **Volání gitu z aplikace** (větev, stav, verze souboru v `HEAD`) nikdy nespustí program, který
  si vybral repozitář: žádné hooky, fsmonitor, filtry, rekurze do submodulů, dodatečné stahování
  ani síťové přenosy.
- **Před čím nechrání: před jinými programy, které běží pod vaším účtem.** Jako každý terminál
  spouští vTerminal to, co se jeho shellům řekne, a říct jim to může každý proces vašeho
  uživatele (úpravou `~/.zshrc`, nastavení aplikace nebo přes socket služby relací). Oprávnění,
  která vTerminalu udělíte (Soubory a složky, Plný přístup k disku), jsou proto fakticky
  k dispozici každému procesu pod vaším účtem — stejně jako u Terminálu nebo iTerm2. Udělujte
  raději jednotlivé složky než plný přístup k disku.

Nahlášení zranitelnosti: viz [SECURITY.md](SECURITY.md).

### Co se kde ukládá

Vše je v `~/Library/Application Support/vTerminal/`: `settings.json` (lze upravovat ručně,
změny platí hned), `state.json` (pracovní prostory, karty, rozvržení), `sessions/` (snímky
terminálů — obsahují, co vaše terminály zobrazily), `backups/` (neuložený text editoru),
`grants.json`, `session-origins.json`, `replace-journal.json`, `logs/` (s omezenou velikostí),
`run/` (sockety) a `Chromium/`. Nic neopouští Mac. Ukazatel využití čte `~/.claude/projects`
a `~/.codex/sessions` (nebo `CLAUDE_CONFIG_DIR` / `CODEX_HOME`) — jen čísla a časy, nikdy obsah
konverzací, a jen dokud je položka vidět. Claude Code hlásí své limity v procentech jen příkazu
stavového řádku; Nastavení › Agenti a oznámení › Využití › _Zobrazovat limity Claude Code (%)_ (výchozí
vypnuto) tam nainstaluje malý hook, který uloží jen tato čísla a pak beze změny spustí váš
předchozí příkaz stavového řádku; vypnutím se vaše nastavení přesně obnoví.

## Sestavení ze zdrojů

Potřebujete macOS 14+ na Apple Silicon, Node.js 24 (`.nvmrc`), Xcode Command Line Tools (kvůli
nativnímu doplňku) a git. Instalace závislostí potřebuje jednou síť a stejně tak první
`npm run package` (stáhne připnutou verzi Node.js pro službu relací a ověří její SHA-256);
aplikace sama nikdy.

```sh
git clone https://github.com/eLh0m3r0/vTerminal.git && cd vTerminal
npm ci                 # závislosti, binárka Electronu, nativní doplněk
npm run dev            # spuštění ze zdrojů (vlastní data: ~/Library/Application Support/vTerminal-dev)
npm run check          # typy + lint + unit/integrační testy + sestavení + end-to-end testy
npm run package        # dist/mac-arm64/vTerminal.app (vydání) a testovací sestavení s inspektorem
```

`npm run dev` má vlastní data i vlastní službu relací, takže se nainstalované kopie nikdy
nedotkne. Jak vznikají vydání: [docs/RELEASING.md](docs/RELEASING.md). Jak přispět:
[CONTRIBUTING.md](CONTRIBUTING.md).

## Testy a kvalita

- **Unit a integrační testy (Vitest)** — 1 755 testů ve 130 souborech: strom rozvržení podoken
  (včetně testů vlastností s fast-check), schémata IPC a pravidla přístupu k souborům, protokol
  služby relací a serializace snímků (náhodné obrazovky převedené tam a zpět buňku po buňce),
  klient SFTP proti systémovému `sftp-server`, izolace gitu proti nepřátelským repozitářům,
  integrace shellu v bashi 3.2 i 5, kontrast ve všech 16 motivech, shoda klíčů češtiny
  a angličtiny a tabulky zkratek v README.
- **End-to-end testy (Playwright ovládá skutečnou aplikaci v Electronu)** — 192 testů ve
  45 souborech: terminály a celoobrazovkové programy (vim, less, nano, top, man, `git log`),
  šířky znaků Unicode, myš, vkládání, záplava 100 MB výstupu, změna velikosti během výstupu,
  přetrvání a obnova relací, přetahování v průzkumníku se skutečnými soubory, SSH a SFTP proti
  dočasnému `sshd` na localhostu, agenti (falešné procesy agentů, nikdy skuteční), nastavení,
  motivy, kontrola nulové sítě a průchody rozvržením v úzkých podoknech.
- **Zabalená aplikace** se kontroluje tak, jak se dodává: `npm run package` ověří podpis,
  hardened runtime, oprávnění a pojistky Electronu každého sestavení a testy balíčku spustí
  skutečnou binárku, provedou příkaz přes službu relací a ověří, že `ELECTRON_RUN_AS_NODE=1`
  ani `--inspect` z aplikace neudělají spouštěč skriptů.
- **Izolace**: každý běh testů má vlastní dočasnou složku aplikace, vlastní službu relací
  i server SSH a selže, pokud po sobě nechá běžící proces. `VTERM_E2E_HIDDEN=1` drží všechna okna
  běhu neviditelná (bez ikony v Docku, bez přebírání fokusu), takže sada může běžet, zatímco
  pracujete.
- **Upřímně k nestabilitě**: end-to-end sada pouští čtyři okna aplikace souběžně a každému testu
  dovolí **jeden opakovaný pokus**. Ve 13 úplných bězích selhal zhruba jeden test ze 300 jednou —
  vždy takový, který pracuje s ukazatelem nebo fokusem, pokaždé jiný a samostatně vždy prošel;
  opakované testy se hlásí jako nestabilní, neschovávají se.
- **CI** (GitHub Actions, Apple Silicon): kontrola typů, lint, formátování a sady Vitestu při
  každém pushi. End-to-end sada v CI **neběží**: při jednom pokusu na macOS runneru GitHubu prošlo
  181 ze 192 testů, 1 až napodruhé a 10 selhalo — testy SSH (přihlašovací shell účtu na runneru
  je bash, testy čekají zsh) a testy vázané na čas na jeho třech jádrech (složka s 10 000 položkami,
  záplava 100 MB). Spouští se lokálně, se skrytými okny, před každým vydáním.

### Výkon

Změřeno `npm run perf` na zabalené aplikaci 29. 11. 2026 (Apple M1 Max, 64 GB, macOS 26.2, při
jiné práci na stroji: load average ≈ 11–20). Limity ověřuje sám test.

<!-- perf:start -->

| Měření                                                                         | Výsledek           | Limit                   |
| ------------------------------------------------------------------------------ | ------------------ | ----------------------- |
| Studený start → první použitelná výzva, vydané sestavení (medián z 5)          | 563 ms             | ≤ 800 ms                |
| Znovupřipojení k 10 běžícím relacím                                            | 400–430 ms         | ≤ 500 ms                |
| Stisk klávesy → znak na obrazovce (medián)                                     | 6,3 ms             | ≤ 1 snímek v našem kódu |
| První ⇧⌘P (stisk → paleta na obrazovce)                                        | 15 ms              | < 100 ms                |
| Paměť, 1 pracovní prostor s 1 terminálem, všechny procesy (physical footprint) | ≈ 230 MB           | ≤ 350 MB                |
| Paměť navíc na terminál na pozadí (ustálená)                                   | 1,8 MB             | ≤ 8 MB                  |
| CPU v nečinnosti, aplikace / služba relací                                     | 0,1 % / 0 %        | < 0,5 %                 |
| `cat` 100 MB: ⌃C → výstup se zastaví / výzva zpět                              | 8–19 ms / 10–25 ms | ≤ 200 ms                |

<!-- perf:end -->

První spuštění čerstvě sestavené nebo stažené kopie trvá déle (naměřeno ≈ 2,3 s), protože macOS
jednou ověřuje nový podpis.

## Známá omezení

- **Bez notarizace.** Vydání jsou podepsaná vlastním certifikátem vTerminalu (self-signed), ne
  Apple Developer ID, takže Gatekeeper potřebuje jednorázové schválení popsané v části
  [Stažení](#stažení). Oprávnění macOS jsou vázaná na podpis, takže se na ně macOS po aktualizaci
  může zeptat znovu.
- Jen macOS na Apple Silicon; žádná sestavení pro Windows, Linux ani Intel.
- SSH: vzdálené složky se neaktualizují živě (SFTP změny nehlásí; obnoví se při návratu do okna,
  po operacích vTerminalu a tlačítkem Obnovit); vzdálené shelly nemají integraci; mazání na
  serveru je nevratné (vždy se ptá); SFTP nepřenese rozšířené atributy, ACL ani příznaky souborů.
- Stavy skutečných CLI `claude` a `codex` se živě ověřily jen u jejich úvodních dialogů; ostatní
  stavy stojí na zdokumentovaném protokolu a na heuristice. Codex žádný stavový protokol
  nepoužívá, takže u něj jde jen o heuristiku.
- Automatické testy nepokrývají: skutečné přetahování z Finderu a do něj (simulováno se
  skutečnými soubory a skutečnými událostmi DOM), pouštění na ikonu v Docku, skládání znaků IME,
  VoiceOver, vykreslování glyfů přes WebGL. htop a tmux se kontrolují jen ručně.
- Značky výzev (⌘↑ / ⌘↓) nejsou součástí snímků relací, takže po znovupřipojení jsou označené
  jen další výzvy. Klávesnicový protokol kitty není k dispozici (xterm.js 6 ho nemá).
- V této verzi není: pomocný příkaz `vterm` pro příkazovou řádku, ukazatel „běží N min“ u
  podokna, obousměrné posouvání mezi editorem a náhledem Markdownu.

## Odinstalace

1. Ve vTerminalu zvolte **vTerminal › Ukončit vTerminal i všechny relace** (nebo `pkill -f vtermd`,
   což ukončí i jeho shelly).
2. Pokud jste zapnuli _Zobrazovat limity Claude Code (%)_, nejdřív to vypněte: tím se obnoví váš
   předchozí `statusLine` v Claude Code.
3. Smažte `/Applications/vTerminal.app` a pokud si data nechcete nechat, také
   `~/Library/Application Support/vTerminal/` a `~/Library/Preferences/dev.vterminal.app.plist`.
   vTerminal nic dalšího neinstaluje: žádné položky po přihlášení, launch agenty ani konfiguraci
   shellu.
4. Případně mu odeberte oprávnění v Nastavení systému › Soukromí a zabezpečení, nebo
   `tccutil reset All dev.vterminal.app`.

## Jak vznikl

vTerminal navrhl a vedl jeho autor — produktová rozhodnutí, specifikace, kontrola návrhu
a převzetí — a implementoval ho s Claude Code, který pracoval jako AI parťák při programování
i jako tým agentů na souběžných větvích funkcí. Vydání předcházela nezávislá kola revizí (kód,
UX a závěrečné QA) a jejich nálezy se opravily i s testy.

## Licence

MIT — Copyright (c) 2026 Václav Mudra. Viz [LICENSE](LICENSE).
