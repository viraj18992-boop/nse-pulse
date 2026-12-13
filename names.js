// Company names for common NSE symbols, so search works by name ("Infosys" -> INFY).
// The NSE MCP servers search by symbol only. Names learned from the live market wrap are added at runtime.
// Entries whose symbol isn't in the live equity list are ignored by the search.
export const NAMES = Object.fromEntries(`
RELIANCE:Reliance Industries|TCS:Tata Consultancy Services|HDFCBANK:HDFC Bank|ICICIBANK:ICICI Bank|INFY:Infosys
SBIN:State Bank of India (SBI)|BHARTIARTL:Bharti Airtel|ITC:ITC|LT:Larsen & Toubro (L&T)|HINDUNILVR:Hindustan Unilever (HUL)
KOTAKBANK:Kotak Mahindra Bank|AXISBANK:Axis Bank|BAJFINANCE:Bajaj Finance|BAJAJFINSV:Bajaj Finserv|BAJAJ-AUTO:Bajaj Auto
MARUTI:Maruti Suzuki|M&M:Mahindra & Mahindra|TMPV:Tata Motors Passenger Vehicles|TMCV:Tata Motors Commercial Vehicles
SUNPHARMA:Sun Pharmaceutical|DRREDDY:Dr. Reddy's Laboratories|CIPLA:Cipla|DIVISLAB:Divi's Laboratories|APOLLOHOSP:Apollo Hospitals
HCLTECH:HCL Technologies|WIPRO:Wipro|TECHM:Tech Mahindra|LTIM:LTIMindtree|ASIANPAINT:Asian Paints|TITAN:Titan Company
ULTRACEMCO:UltraTech Cement|GRASIM:Grasim Industries|NESTLEIND:Nestle India|BRITANNIA:Britannia Industries
TATACONSUM:Tata Consumer Products|TATASTEEL:Tata Steel|JSWSTEEL:JSW Steel|HINDALCO:Hindalco Industries|COALINDIA:Coal India
ONGC:Oil and Natural Gas Corporation (ONGC)|NTPC:NTPC|POWERGRID:Power Grid Corporation|BPCL:Bharat Petroleum (BPCL)
IOC:Indian Oil Corporation|HINDPETRO:Hindustan Petroleum (HPCL)|ADANIENT:Adani Enterprises|ADANIPORTS:Adani Ports and SEZ
ADANIGREEN:Adani Green Energy|ADANIPOWER:Adani Power|ADANIENSOL:Adani Energy Solutions|EICHERMOT:Eicher Motors (Royal Enfield)
HEROMOTOCO:Hero MotoCorp|TVSMOTOR:TVS Motor|SHRIRAMFIN:Shriram Finance|HDFCLIFE:HDFC Life Insurance|SBILIFE:SBI Life Insurance
ICICIPRULI:ICICI Prudential Life|ICICIGI:ICICI Lombard General Insurance|LICI:Life Insurance Corporation of India (LIC)
INDUSINDBK:IndusInd Bank|BANKBARODA:Bank of Baroda|PNB:Punjab National Bank|CANBK:Canara Bank|UNIONBANK:Union Bank of India
IDFCFIRSTB:IDFC First Bank|YESBANK:Yes Bank|FEDERALBNK:Federal Bank|AUBANK:AU Small Finance Bank|BANDHANBNK:Bandhan Bank
TRENT:Trent (Westside, Zudio)|DMART:Avenue Supermarts (DMart)|ETERNAL:Eternal (Zomato, Blinkit)|SWIGGY:Swiggy
NYKAA:FSN E-Commerce (Nykaa)|PAYTM:One 97 Communications (Paytm)|POLICYBZR:PB Fintech (Policybazaar)|INDIGO:InterGlobe Aviation (IndiGo)
IRCTC:Indian Railway Catering and Tourism (IRCTC)|IRFC:Indian Railway Finance Corporation|RVNL:Rail Vikas Nigam
HAL:Hindustan Aeronautics|BEL:Bharat Electronics|BHEL:Bharat Heavy Electricals|MAZDOCK:Mazagon Dock Shipbuilders
SIEMENS:Siemens|ABB:ABB India|PIDILITIND:Pidilite Industries (Fevicol)|DABUR:Dabur India|GODREJCP:Godrej Consumer Products
MARICO:Marico|COLPAL:Colgate-Palmolive India|HAVELLS:Havells India|VOLTAS:Voltas|DLF:DLF|GODREJPROP:Godrej Properties
LODHA:Lodha Developers (Macrotech)|VEDL:Vedanta|HINDZINC:Hindustan Zinc|JINDALSTEL:Jindal Steel|SAIL:Steel Authority of India (SAIL)
NMDC:NMDC|GAIL:GAIL India|TATAPOWER:Tata Power|JSWENERGY:JSW Energy|ADANIGAS:Adani Total Gas|AMBUJACEM:Ambuja Cements
ACC:ACC|SHREECEM:Shree Cement|ZYDUSLIFE:Zydus Lifesciences|LUPIN:Lupin|TORNTPHARM:Torrent Pharmaceuticals|AUROPHARMA:Aurobindo Pharma
MPHASIS:Mphasis|PERSISTENT:Persistent Systems|COFORGE:Coforge|NAUKRI:Info Edge (Naukri)|JIOFIN:Jio Financial Services
CHOLAFIN:Cholamandalam Investment and Finance|MUTHOOTFIN:Muthoot Finance|BAJAJHLDNG:Bajaj Holdings|MOTHERSON:Samvardhana Motherson
BOSCHLTD:Bosch|MRF:MRF|TATAELXSI:Tata Elxsi|TATACOMM:Tata Communications|TATACHEM:Tata Chemicals|TATATECH:Tata Technologies
INDHOTEL:Indian Hotels (Taj)|KALYANKJIL:Kalyan Jewellers|ASHOKLEY:Ashok Leyland|CGPOWER:CG Power|POLYCAB:Polycab India
DIXON:Dixon Technologies|HYUNDAI:Hyundai Motor India|IDEA:Vodafone Idea|SUZLON:Suzlon Energy|PFC:Power Finance Corporation
RECLTD:REC|NHPC:NHPC|IREDA:Indian Renewable Energy Development Agency|BSE:BSE|MCX:Multi Commodity Exchange|CDSL:Central Depository Services
ANGELONE:Angel One|HDFCAMC:HDFC Asset Management|PIIND:PI Industries|UPL:UPL|PATANJALI:Patanjali Foods|VBL:Varun Beverages
UNITDSPR:United Spirits|UBL:United Breweries|JUBLFOOD:Jubilant FoodWorks (Domino's)|PAGEIND:Page Industries (Jockey)
`.trim().split(/[|\n]/).map(p => { const i = p.indexOf(':'); return [p.slice(0, i), p.slice(i + 1)]; }));
