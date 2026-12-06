// Stage 03: illustrative fixtures only. No database or purchasing side effects.
export const categories = {rings:'Кольца',earrings:'Серьги',necklaces:'Колье',pendants:'Подвесы',bracelets:'Браслеты',chains:'Цепи',brooches:'Броши',watches:'Часы',diamonds:'Бриллианты'};
const image = (path) => '/site/images/' + path + '.webp';
const lifestyleByCategory = {
  rings: image('products/green-ring'),
  earrings: image('products/green-ring'),
  pendants: image('products/green-ring'),
  necklaces: image('products/green-ring'),
  bracelets: image('products/green-ring'),
  chains: image('products/green-ring'),
};
const make = (slug, name, category, photo, extra = {}) => ({
  slug,
  name,
  category,
  sku:'DEMO-'+slug.toUpperCase(),
  metal:'Золото',
  color:'Жёлтый',
  fineness:'585',
  stones:'Без вставок',
  size:null,
  weight:null,
  price:null,
  condition:'new',
  collections:['new'],
  photos:[image(photo)],
  cardPhotos:[image(photo)],
  branches:[],
  ...extra,
});
const diamond = {stones:'Бриллианты'};
const exclusive = {collections:['exclusive'],...diamond};
const used = {condition:'used',collections:['history'],conditionDescription:'Демонстрационный пример: следы носки.',defects:'Пример: мелкие царапины.',completeness:'Пример: без оригинальной коробки.'};
export const previewProducts = [
 make('honey-ring','Кольцо с геометрическим ободком','rings','products/honey-ring',{...diamond,size:'17',weight:4.2,price:8950000,collections:['new','gifts']}),
 make('green-ring','Кольцо с зелёной вставкой','rings','products/green-ring',{stones:'Цветной камень',size:'17',price:6900000,collections:['new','gifts'],photoLabels:['Имиджевая фотография на модели']}),
 make('step-pendant','Подвеска с прямоугольной вставкой','pendants','products/step-pendant',{...diamond,color:'Белый',price:5600000,weight:2.1,collections:['new','gifts']}),
 make('statement-ring','Кольцо с крупным камнем','rings','products/statement-ring',{...diamond,color:'Белый',size:'18',price:18900000,weight:5.7,collections:['exclusive']}),
 make('hoop-earrings','Серьги-кольца','earrings','products/hoop-earrings',{...diamond,price:4200000,weight:3.1,collections:['new','gifts']}),
 make('classic-ring','Классическое кольцо','rings','products/classic-ring',{...diamond,size:'16.5',price:3900000,weight:2.8,...used}),
 make('leaf-earrings','Серьги Листья','earrings','products/leaf-earrings',{price:2600000,weight:2.4}),
 make('necklace','Колье с круглой вставкой','necklaces','products/necklace',{...diamond,price:3400000,size:'45',collections:['new','gifts']}),
 make('gold-chain','Золотая цепь','chains','products/gold-chain',{price:4800000,size:'50',weight:5.1,...used}),
 make('flower-brooch','Брошь Цветок','brooches','products/flower-brooch',{...diamond,price:3100000}),
 make('classic-watch','Часы с золотистым браслетом','watches','products/classic-watch',{metal:null,color:null,fineness:null,price:null}),
 make('diamond','Круглый бриллиант','diamonds','products/diamond',{metal:null,color:null,fineness:null,...diamond}),
 make('new-pendant','Подвеска с четырьмя лепестками','pendants','products/new-pendant',{stones:'Перламутр',collections:['new','gifts']}),
 make('new-solitaire','Кольцо с круглым камнем','rings','products/new-solitaire',{...diamond,size:'17',collections:['new','gifts']}),
 make('paired-rings','Парные кольца','rings','products/paired-rings',{...diamond,collections:['new']}),
 make('emerald-cut','Кольцо с прямоугольным камнем','rings','products/emerald-cut',{...exclusive,size:'17',price:11000000}),
 make('drop-earrings','Серьги с каплевидными вставками','earrings','products/drop-earrings',exclusive),
 make('tennis-bracelet','Теннисный браслет','bracelets','products/tennis-bracelet',{...exclusive,size:'18'}),
 make('solitaire','Кольцо с круглым камнем','rings','products/solitaire',{...exclusive,size:'16'}),
 make('clover-pendant','Подвеска с четырьмя лепестками','pendants','products/clover-pendant',{collections:['exclusive'],stones:'Перламутр'}),
].map((product,index) => {
  const detailedPhotos = ['honey-ring','step-pendant','statement-ring'].includes(product.slug)
    ? [...product.photos, image('products/'+product.slug+'-detail')]
    : [...product.photos];
  const lifestyle = lifestyleByCategory[product.category];
  const cardPhotos = [...product.cardPhotos];
  if (lifestyle && !cardPhotos.includes(lifestyle)) cardPhotos.push(lifestyle);
  return {
    ...product,
    photos: detailedPhotos,
    cardPhotos: cardPhotos.slice(0, 2),
    photoLabels: product.photoLabels ?? ['Предметная фотография', 'Дополнительный ракурс'],
    branches: index % 3 === 0 ? ['demo-1'] : index % 3 === 1 ? ['demo-2'] : [],
  };
});
export const previewBranches = [{id:'demo-1',name:'Тестовый филиал 1'},{id:'demo-2',name:'Тестовый филиал 2'},{id:'demo-3',name:'Тестовый филиал 3'},{id:'demo-4',name:'Тестовый филиал 4'}];
export function catalogPreview(env) {
  const enabled=env.NODE_ENV==='development';
  return {demo:enabled,ready:enabled,products:enabled?previewProducts:[],branches:enabled?previewBranches:[]};
}
