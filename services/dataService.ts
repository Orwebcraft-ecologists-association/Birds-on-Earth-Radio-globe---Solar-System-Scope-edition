
import type { RadioStation, BirdSighting, TreeSighting, INaturalistObservation } from '../types';
import { prepackagedStations } from './stationData';
import { normalizeCountryName, repairStationCoordinates } from './worldGeography';

// --- Data Cleaning and Validation ---

/**
 * Cleans, standardizes, and geographically verifies a single radio station object.
 * @param station The raw radio station object.
 * @returns A cleaned, truly positioned radio station object.
 */
const cleanStationData = (station: RadioStation): RadioStation => {
  // 1. Clean and normalize tags
  let tags = station.tags || '';
  if (typeof tags !== 'string' || tags.trim() === '') {
    tags = 'various';
  } else {
    tags = tags.split(',').map(t => t.trim().toLowerCase()).filter(Boolean).join(',');
  }

  // 2. Normalize country name & repair missing/ocean/wrong-country coordinates
  const country = normalizeCountryName(station.country || '');
  return repairStationCoordinates({
    ...station,
    tags,
    country,
  });
};


// Fetches a list of available radio-browser.info servers.
// Includes a hardcoded fallback list for maximum reliability.
const getApiServers = async (): Promise<string[]> => {
    // These are known to be reliable. Added more diverse servers for resilience.
    const fallbackServers = [
        'de1.api.radio-browser.info',
        'de2.api.radio-browser.info',
        'nl1.api.radio-browser.info',
        'fr1.api.radio-browser.info',
        'at1.api.radio-browser.info',
        'radiobrowser.prod.api.onlineradiobox.com',
    ];

    try {
        // 'all.api...' is the recommended endpoint for discovering servers.
        const response = await fetch('https://all.api.radio-browser.info/json/servers');
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const servers: { name: string }[] = await response.json();
        const serverNames = servers.map(server => server.name);
        // Randomize server list to distribute load and not always hit the same one first.
        return serverNames.sort(() => Math.random() - 0.5);
    } catch (error) {
        console.warn('Could not fetch dynamic server list, using hardcoded fallbacks.', error);
        // Randomize fallbacks as well.
        return fallbackServers.sort(() => Math.random() - 0.5);
    }
};

export interface StationsFetchResult {
    stations: RadioStation[];
    source: 'live' | 'cache' | 'bundled';
    updatedAt?: number;
}

export const fetchStationsWithSource = async (): Promise<StationsFetchResult> => {
    const processAndAddStation = (station: RadioStation, stationMap: Map<string, RadioStation>) => {
        if (!station || !station.stationuuid) return;
        if (!station.url_resolved || typeof station.url_resolved !== 'string' || station.url_resolved.trim() === '') return;
        if (!station.country || typeof station.country !== 'string' || station.country.trim() === '') return;

        const cleanedStation = cleanStationData(station);
        if (
            !Number.isFinite(cleanedStation.geo_lat) ||
            !Number.isFinite(cleanedStation.geo_long) ||
            cleanedStation.geo_lat < -90 ||
            cleanedStation.geo_lat > 90 ||
            cleanedStation.geo_long < -180 ||
            cleanedStation.geo_long > 180 ||
            (Math.abs(cleanedStation.geo_lat) < 0.01 && Math.abs(cleanedStation.geo_long) < 0.01)
        ) {
            return;
        }

        stationMap.set(cleanedStation.stationuuid, cleanedStation);
    };

    const getBundledStations = (): RadioStation[] => {
        const stationMap = new Map<string, RadioStation>();
        prepackagedStations.forEach(station => processAndAddStation(station, stationMap));
        return Array.from(stationMap.values());
    };

    // If explicitly offline, return IndexedDB cached stations immediately without waiting on network timeouts
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        const cached = await loadStationsFromCache();
        if (cached && cached.stations.length > 0) {
            return { stations: cached.stations, source: 'cache', updatedAt: cached.updatedAt };
        }
        return { stations: getBundledStations(), source: 'bundled' };
    }

    try {
        const servers = await getApiServers();
        const promises = servers.slice(0, 6).map(server =>
            new Promise<RadioStation[]>(async (resolve, reject) => {
                try {
                    const baseUrl = `https://${server}`;
                    const url = `${baseUrl}/json/stations/byvotes?limit=10000&hidebroken=true`;
                    const response = await fetch(url, { signal: AbortSignal.timeout(12000) });

                    if (!response.ok) {
                        return reject(new Error(`Server ${server} status ${response.status}`));
                    }
                    const stations = await response.json();
                    if (stations && stations.length > 0) {
                        return resolve(stations);
                    }
                    return reject(new Error(`Server ${server} returned empty list`));
                } catch (error) {
                    return reject(error);
                }
            })
        );

        const liveStations = await new Promise<RadioStation[]>((resolve, reject) => {
            let rejectedCount = 0;
            if (promises.length === 0) {
                return reject(new Error('No promises were provided to race.'));
            }
            promises.forEach(p => {
                p.then(resolve).catch(() => {
                    rejectedCount++;
                    if (rejectedCount === promises.length) {
                        reject(new Error('All fetch attempts failed.'));
                    }
                });
            });
        });

        const stationMap = new Map<string, RadioStation>();
        liveStations.forEach(station => processAndAddStation(station, stationMap));
        prepackagedStations.forEach(station => processAndAddStation(station, stationMap));

        const combinedStations = Array.from(stationMap.values());
        void saveStationsToCache(combinedStations);
        return { stations: combinedStations, source: 'live', updatedAt: Date.now() };
    } catch {
        const cached = await loadStationsFromCache();
        if (cached && cached.stations.length > 0) {
            return { stations: cached.stations, source: 'cache', updatedAt: cached.updatedAt };
        }
        return { stations: getBundledStations(), source: 'bundled' };
    }
};

export const fetchStations = async (): Promise<RadioStation[]> => {
    const result = await fetchStationsWithSource();
    return result.stations;
};


export const connectToBirdNET = (
    onSighting: (sighting: BirdSighting) => void,
    onOpen: () => void,
    onClose: () => void
): (() => void) => {
    try {
        const socket = new WebSocket('wss://birdnet.cornell.edu/map/ws');

        socket.onopen = () => {
            console.log("WebSocket connection established.");
            onOpen();
        };

        socket.onmessage = (event) => {
            try {
                const message = JSON.parse(event.data);
                if (message.type === 'sighting' && message.lat != null && message.lon != null) {
                    
                    const latInput = message.lat;
                    const lonInput = message.lon;

                    if ((typeof latInput !== 'number' && typeof latInput !== 'string') || (typeof lonInput !== 'number' && typeof lonInput !== 'string')) {
                         console.warn(`Discarding sighting with invalid coordinate types: lat=${latInput}, lon=${lonInput}`);
                         return;
                    }

                    const lat = parseFloat(latInput as string);
                    const lon = parseFloat(lonInput as string);

                    // Rigorous validation: Ensure coordinates are valid numbers AND within the correct range.
                    if (!isNaN(lat) && !isNaN(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
                        message.lat = lat;
                        message.lon = lon;
                        onSighting(message);
                    } else {
                         console.warn(`Discarding sighting with invalid or out-of-range coordinates: lat=${latInput}, lon=${lonInput}`);
                    }
                }
            } catch (e) {
                // Ignore non-JSON messages
            }
        };

        socket.onerror = (error) => {
            console.warn("WebSocket connection error. This is often due to network policies.", error);
            socket.close(); // This will trigger onclose
        };

        socket.onclose = () => {
            console.log("WebSocket connection closed. Falling back to simulation.");
            onClose();
        };

        return () => {
            if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
                socket.close();
            }
        };

    } catch (e) {
        console.error("Failed to create WebSocket.", e);
        onClose();
        return () => {};
    }
};

// Fix: Changed NodeJS.Timeout to number for browser compatibility.
let simulationInterval: number | null = null;
export const startSimulation = (onSighting: (sighting: BirdSighting) => void) => {
    if (simulationInterval) return;

    const hotspots = [
        { lat: -3.4, lon: -62.2 }, // South America
        { lat: 1.0, lon: 20.0 },   // Africa
        { lat: 40, lon: -95 },     // North America
        { lat: 50, lon: 15 },      // Europe
        { lat: -10, lon: 130 }     // Oceania/SE Asia
    ];
    const species = [
        // North America
        { c: "American Robin", s: "Turdus migratorius" }, 
        { c: "Blue Jay", s: "Cyanocitta cristata" }, 
        { c: "Northern Cardinal", s: "Cardinalis cardinalis"},
        { c: "Bald Eagle", s: "Haliaeetus leucocephalus" },
        { c: "Mourning Dove", s: "Zenaida macroura" },
        { c: "American Goldfinch", s: "Spinus tristis" },
        { c: "Ruby-throated Hummingbird", s: "Archilochus colubris" },
        { c: "Downy Woodpecker", s: "Dryobates pubescens" },
        { c: "Great Horned Owl", s: "Bubo virginianus" },
        { c: "Peregrine Falcon", s: "Falco peregrinus" },
        { c: "California Condor", s: "Gymnogyps californianus" },
        { c: "Wild Turkey", s: "Meleagris gallopavo" },
        // Europe
        { c: "European Robin", s: "Erithacus rubecula"},
        { c: "Common Blackbird", s: "Turdus merula" },
        { c: "Common Chaffinch", s: "Fringilla coelebs" },
        { c: "Eurasian Blue Tit", s: "Cyanistes caeruleus" },
        { c: "Great Tit", s: "Parus major" },
        { c: "Eurasian Magpie", s: "Pica pica" },
        { c: "White Stork", s: "Ciconia ciconia" },
        { c: "Eurasian Jay", s: "Garrulus glandarius" },
        { c: "Hoopoe", s: "Upupa epops" },
        { c: "Golden Eagle", s: "Aquila chrysaetos" },
        // South America
        { c: "Scarlet Macaw", s: "Ara macao" },
        { c: "Toco Toucan", s: "Ramphastos toco" },
        { c: "Andean Cock-of-the-rock", s: "Rupicola peruvianus" },
        { c: "Sword-billed Hummingbird", s: "Ensifera ensifera" },
        { c: "Hoatzin", s: "Opisthocomus hoazin" },
        { c: "Hyacinth Macaw", s: "Anodorhynchus hyacinthinus" },
        { c: "Guianan Cock-of-the-rock", s: "Rupicola rupicola" },
        { c: "Harpy Eagle", s: "Harpia harpyja" },
        { c: "Andean Condor", s: "Vultur gryphus" },
        { c: "Resplendent Quetzal", s: "Pharomachrus mocinno" },
        // Africa
        { c: "African Grey Parrot", s: "Psittacus erithacus" },
        { c: "Lilac-breasted Roller", s: "Coracias caudatus" },
        { c: "Helmeted Guineafowl", s: "Numida meleagris" },
        { c: "Malachite Kingfisher", s: "Corythornis cristatus" },
        { c: "Ostrich", s: "Struthio camelus" },
        { c: "Secretarybird", s: "Sagittarius serpentarius" },
        { c: "Red-billed Hornbill", s: "Tockus erythrorhynchus" },
        { c: "Shoebill", s: "Balaeniceps rex" },
        { c: "Southern Ground Hornbill", s: "Bucorvus leadbeateri" },
        { c: "Violet-backed Starling", s: "Cinnyricinclus leucogaster" },
        // Asia/Australia
        { c: "Superb Fairywren", s: "Malurus cyaneus" },
        { c: "Rainbow Lorikeet", s: "Trichoglossus moluccanus" },
        { c: "Common Kingfisher", s: "Alcedo atthis" },
        { c: "Indian Peafowl", s: "Pavo cristatus" },
        { c: "Great Hornbill", s: "Buceros bicornis" },
        { c: "Atlantic Puffin", s: "Fratercula arctica" },
        { c: "Laughing Kookaburra", s: "Dacelo novaeguineae" },
        { c: "Red-crowned Crane", s: "Grus japonensis" },
        { c: "Kea", s: "Nestor notabilis" },
        { c: "Gouldian Finch", s: "Chloebia gouldiae" },
        { c: "Victoria Crowned Pigeon", s: "Goura victoria" },
        { c: "Kakapo", s: "Strigops habroptilus" },
        { c: "Mandarin Duck", s: "Aix galericulata" },
        { c: "Greater Bird-of-paradise", s: "Paradisaea apoda" },
        { c: "Philippine Eagle", s: "Pithecophaga jefferyi" },
        { c: "Splendid Fairywren", s: "Malurus splendens" },
        { c: "Tawny Frogmouth", s: "Podargus strigoides" },
        { c: "Wilson's Bird-of-paradise", s: "Cicinnurus respublica" },
        { c: "Himalayan Monal", s: "Lophophorus impejanus" },
        { c: "Siberian Crane", s: "Leucogeranus leucogeranus" },
    ];

    simulationInterval = window.setInterval(() => {
        const hotspot = hotspots[Math.floor(Math.random() * hotspots.length)];
        const bird = species[Math.floor(Math.random() * species.length)];
        const data: Omit<BirdSighting, 'id' | 'createdAt'> = {
            lat: hotspot.lat + (Math.random() - 0.5) * 20,
            lon: hotspot.lon + (Math.random() - 0.5) * 20,
            common_name: bird.c,
            scientific_name: bird.s,
            confidence: Math.random() * 0.5 + 0.5
        };
        // The App component will add id and createdAt
        onSighting(data as BirdSighting);
     }, 2000);
};

export const stopSimulation = () => {
    if (simulationInterval) {
        clearInterval(simulationInterval);
        simulationInterval = null;
    }
};

const SIMULATION_TREES = [
    // North America
    { c: "Coast Redwood", s: "Sequoia sempervirens" },
    { c: "Quaking Aspen", s: "Populus tremuloides" },
    { c: "Sugar Maple", s: "Acer saccharum" },
    { c: "Ponderosa Pine", s: "Pinus ponderosa" },
    // South America
    { c: "Kapok Tree", s: "Ceiba pentandra" },
    { c: "Jacaranda", s: "Jacaranda mimosifolia" },
    { c: "Brazil Nut Tree", s: "Bertholletia excelsa" },
    // Europe
    { c: "Silver Birch", s: "Betula pendula" },
    { c: "English Oak", s: "Quercus robur" },
    { c: "Scots Pine", s: "Pinus sylvestris" },
    // Africa
    { c: "Baobab", s: "Adansonia digitata" },
    { c: "Acacia Tortilis", s: "Vachellia tortilis" },
    { c: "Sausage Tree", s: "Kigelia africana" },
    // Asia
    { c: "Japanese Cherry", s: "Prunus serrulata" },
    { c: "Ginkgo Biloba", s: "Ginkgo biloba" },
    { c: "Banyan Tree", s: "Ficus benghalensis" },
    // Australia
    { c: "Eucalyptus", s: "Eucalyptus globulus" },
    { c: "Golden Wattle", s: "Acacia pycnantha" },
];

let treeSimulationInterval: number | null = null;

export const startTreeSimulation = (onSighting: (sighting: Omit<TreeSighting, 'id' | 'createdAt' | 'imageUrl'>) => void) => {
    if (treeSimulationInterval) return;

    const hotspots = [
        { lat: -3.4, lon: -62.2 }, // South America
        { lat: 1.0, lon: 20.0 },   // Africa
        { lat: 40, lon: -95 },     // North America
        { lat: 50, lon: 15 },      // Europe
        { lat: -25, lon: 130 },    // Australia
        { lat: 35, lon: 105 }      // Asia
    ];

    treeSimulationInterval = window.setInterval(() => {
        const hotspot = hotspots[Math.floor(Math.random() * hotspots.length)];
        const tree = SIMULATION_TREES[Math.floor(Math.random() * SIMULATION_TREES.length)];
        const data = {
            lat: hotspot.lat + (Math.random() - 0.5) * 20,
            lon: hotspot.lon + (Math.random() - 0.5) * 20,
            common_name: tree.c,
            scientific_name: tree.s,
        };
        onSighting(data);
     }, 4500);
};

export const stopTreeSimulation = () => {
    if (treeSimulationInterval) {
        clearInterval(treeSimulationInterval);
        treeSimulationInterval = null;
    }
};

export const fetchINaturalistObservations = async (): Promise<INaturalistObservation[]> => {
    try {
        const response = await fetch('https://api.inaturalist.org/v1/observations?per_page=200&order=desc&order_by=created_at');
        if (!response.ok) throw new Error('Failed to fetch iNaturalist data');
        const data = await response.json();
        return data.results
            .filter((obs: any) => obs.location) // Safety check: some observations lack coordinates
            .map((obs: any) => {
                const parts = obs.location.split(',');
                return {
                    id: obs.id,
                    lat: parseFloat(parts[0]),
                    lon: parseFloat(parts[1]),
                    common_name: obs.taxon?.preferred_common_name || obs.taxon?.name || 'Unknown',
                    // Fixed: Use 'obs' instead of 'BirdSighting' (which is a type)
                    scientific_name: obs.taxon?.name || 'Unknown',
                    imageUrl: obs.photos?.[0]?.url || `https://placehold.co/80x80/334155/FFFFFF?text=${obs.taxon?.name?.charAt(0) || '?'}`,
                    user: obs.user?.login || 'Anonymous',
                    observed_on: obs.observed_on_string || obs.created_at,
                    place_guess: obs.place_guess || 'Unknown Location'
                };
            })
            .filter((obs: any) => !isNaN(obs.lat) && !isNaN(obs.lon));
    } catch (e) {
        console.error('iNaturalist fetch error:', e);
        return [];
    }
};

export const getWikipediaUrl = (scientificName?: string, commonName?: string): string => {
    const sci = (scientificName || '').trim();
    const common = (commonName || '').trim();
    const genericTaxa = new Set(['', 'unknown', 'plantae', 'animalia', 'aves', 'fungi', 'insecta']);
    const query = !genericTaxa.has(sci.toLowerCase()) ? sci : common || sci;
    if (!query) {
        return 'https://en.wikipedia.org/wiki/Main_Page';
    }
    return `https://en.wikipedia.org/wiki/${encodeURIComponent(query.replace(/\s+/g, '_'))}`;
};

export const getImageURL = async (scientificName: string, cache: Map<string, string>): Promise<string> => {
    if (cache.has(scientificName)) {
        return cache.get(scientificName)!;
    }
    try {
        const query = scientificName.replace(/ /g, '_');
        const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${query}`;
        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(`Failed to fetch image from Wikipedia: ${response.status} ${response.statusText}`);
        }
        const data = await response.json();
        const imageUrl = data.thumbnail ? data.thumbnail.source : `https://placehold.co/80x80/334155/FFFFFF?text=${scientificName.charAt(0)}`;
        cache.set(scientificName, imageUrl);
        return imageUrl;
    } catch (e) {
        console.error(`Could not get image for ${scientificName}:`, e);
        const fallbackUrl = `https://placehold.co/80x80/334155/FFFFFF?text=?`;
        cache.set(scientificName, fallbackUrl);
        return fallbackUrl;
    }
};

// === IndexedDB Caching for Bird Sightings & Radio Station Metadata ===

const DB_NAME = 'BirdsOnEarthDB';
const DB_VERSION = 2;
const SIGHTINGS_STORE = 'sightings';
const STATIONS_STORE = 'stations';
const STATIONS_CACHE_KEY = 'radio_directory_v1';
const CACHE_MAX_AGE = 24 * 60 * 60 * 1000; // 24 hours
const STATIONS_CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 7 days

let dbPromise: Promise<IDBDatabase> | null = null;

const resetDBConnection = () => {
    dbPromise = null;
};

const initDB = (): Promise<IDBDatabase> => {
    if (typeof indexedDB === 'undefined') {
        return Promise.reject(new Error('IndexedDB is unavailable in this environment.'));
    }
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
        try {
            const request = indexedDB.open(DB_NAME, DB_VERSION);

            request.onerror = () => {
                resetDBConnection();
                reject(request.error || new Error('Error opening IndexedDB'));
            };

            request.onblocked = () => {
                resetDBConnection();
                reject(new Error('IndexedDB upgrade blocked by an open connection.'));
            };

            request.onsuccess = () => {
                const db = request.result;
                db.onversionchange = () => {
                    try {
                        db.close();
                    } catch {
                        // Ignore close errors
                    }
                    resetDBConnection();
                };
                db.onclose = () => {
                    resetDBConnection();
                };
                resolve(db);
            };

            request.onupgradeneeded = (event) => {
                const dbInstance = (event.target as IDBOpenDBRequest).result;
                if (!dbInstance.objectStoreNames.contains(SIGHTINGS_STORE)) {
                    const store = dbInstance.createObjectStore(SIGHTINGS_STORE, { keyPath: 'id' });
                    store.createIndex('createdAt', 'createdAt', { unique: false });
                }
                if (!dbInstance.objectStoreNames.contains(STATIONS_STORE)) {
                    dbInstance.createObjectStore(STATIONS_STORE, { keyPath: 'id' });
                }
            };
        } catch (error) {
            resetDBConnection();
            reject(error);
        }
    });
    return dbPromise;
};

const isClosingConnectionError = (error: unknown): boolean => {
    if (!error || typeof error !== 'object') return false;
    const err = error as { name?: unknown; message?: unknown };
    const name = typeof err.name === 'string' ? err.name : '';
    const msg = typeof err.message === 'string' ? err.message.toLowerCase() : '';
    return (
        name === 'InvalidStateError' ||
        msg.includes('connection is closing') ||
        msg.includes('connection has been closed')
    );
};

async function runDBTransaction<T>(
    storeName: string,
    mode: IDBTransactionMode,
    executor: (transaction: IDBTransaction, store: IDBObjectStore) => Promise<T>
): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt++) {
        let db: IDBDatabase;
        try {
            db = await initDB();
            const transaction = db.transaction(storeName, mode);
            const store = transaction.objectStore(storeName);
            return await executor(transaction, store);
        } catch (error) {
            if (attempt === 0 && isClosingConnectionError(error)) {
                resetDBConnection();
                continue;
            }
            throw error;
        }
    }
    throw new Error('IndexedDB transaction failed after reconnect.');
}

export const saveStationsToCache = async (stations: RadioStation[]): Promise<void> => {
    if (!Array.isArray(stations) || stations.length === 0) return;
    try {
        await runDBTransaction<void>(STATIONS_STORE, 'readwrite', (transaction, store) => {
            store.put({
                id: STATIONS_CACHE_KEY,
                updatedAt: Date.now(),
                stations,
            });
            return new Promise<void>((resolve, reject) => {
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error);
                transaction.onabort = () => reject(transaction.error || new Error('Transaction aborted'));
            });
        });
    } catch (error) {
        console.warn('Could not save station metadata to cache:', error);
    }
};

export const loadStationsFromCache = async (): Promise<{ stations: RadioStation[]; updatedAt: number } | null> => {
    try {
        return await runDBTransaction<{ stations: RadioStation[]; updatedAt: number } | null>(
            STATIONS_STORE,
            'readonly',
            (_transaction, store) => {
                const request = store.get(STATIONS_CACHE_KEY);
                return new Promise((resolve, reject) => {
                    request.onsuccess = () => {
                        const record = request.result as { stations?: RadioStation[]; updatedAt?: number } | undefined;
                        if (
                            record &&
                            Array.isArray(record.stations) &&
                            record.stations.length > 0 &&
                            typeof record.updatedAt === 'number' &&
                            Date.now() - record.updatedAt <= STATIONS_CACHE_MAX_AGE
                        ) {
                            resolve({ stations: record.stations, updatedAt: record.updatedAt });
                        } else {
                            resolve(null);
                        }
                    };
                    request.onerror = () => reject(request.error);
                });
            }
        );
    } catch (error) {
        console.warn('Could not load station metadata from cache:', error);
        return null;
    }
};

export const addSightingToCache = async (sighting: BirdSighting): Promise<void> => {
    try {
        await runDBTransaction<void>(SIGHTINGS_STORE, 'readwrite', (transaction, store) => {
            store.put(sighting);

            // Clean up old sightings
            if (store.indexNames.contains('createdAt')) {
                const oldTimestamp = Date.now() - CACHE_MAX_AGE;
                const index = store.index('createdAt');
                const oldSightingsRequest = index.openKeyCursor(IDBKeyRange.upperBound(oldTimestamp));

                oldSightingsRequest.onsuccess = () => {
                    const cursor = oldSightingsRequest.result;
                    if (cursor) {
                        store.delete(cursor.primaryKey);
                        cursor.continue();
                    }
                };
            }

            return new Promise<void>((resolve, reject) => {
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error);
                transaction.onabort = () => reject(transaction.error || new Error('Transaction aborted'));
            });
        });
    } catch (error) {
        console.warn('Could not add sighting to cache:', error);
    }
};

export const loadSightingsFromCache = async (): Promise<BirdSighting[]> => {
    try {
        return await runDBTransaction<BirdSighting[]>(SIGHTINGS_STORE, 'readonly', (_transaction, store) => {
            const recentTimestamp = Date.now() - CACHE_MAX_AGE;
            const request = store.indexNames.contains('createdAt')
                ? store.index('createdAt').getAll(IDBKeyRange.lowerBound(recentTimestamp))
                : store.getAll();

            return new Promise((resolve, reject) => {
                request.onsuccess = () => {
                    const sightings = (request.result as BirdSighting[])
                        .filter((s) => typeof s.createdAt === 'number' && s.createdAt >= recentTimestamp)
                        .sort((a, b) => b.createdAt - a.createdAt);
                    resolve(sightings);
                };
                request.onerror = () => reject(request.error);
            });
        });
    } catch (error) {
        console.warn('Could not load sightings from cache:', error);
        return [];
    }
};
