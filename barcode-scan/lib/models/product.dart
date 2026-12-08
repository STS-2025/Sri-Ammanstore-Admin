import 'package:cloud_firestore/cloud_firestore.dart';

Map<String, dynamic> _primaryVariant(dynamic rawVariants) {
  if (rawVariants is! List) return {};
  for (final candidate in rawVariants) {
    if (candidate is Map) return Map<String, dynamic>.from(candidate);
  }
  return {};
}

class Product {
  final String id;
  final String barcode;
  final String name;
  final double price;
  final int stock;
  final String sku;
  final String? imageUrl;
  final String storeId;

  Product({
    required this.id,
    required this.barcode,
    required this.name,
    required this.price,
    required this.stock,
    required this.sku,
    this.imageUrl,
    required this.storeId,
  });

  factory Product.fromFirestore(DocumentSnapshot doc) {
    final data = doc.data() as Map<String, dynamic>? ?? {};
    final variant = _primaryVariant(data['variants']);
    final images = data['imageUrls'] is List ? data['imageUrls'] as List : const [];
    return Product(
      id: doc.id,
      barcode: variant['barcode']?.toString() ?? '',
      name: data['name']?.toString() ?? data['productName']?.toString() ?? 'Unnamed Product',
      price: ((variant['sellingPrice'] ?? variant['price'] ?? 0.0) as num).toDouble(),
      stock: ((variant['stock'] ?? 0) as num).toInt(),
      sku: variant['sku']?.toString() ?? doc.id,
      imageUrl: images.isNotEmpty ? images[0]?.toString() : null,
      storeId: data['storeId']?.toString() ?? 'STORE_001',
    );
  }

  static Product? fromCatalogData(
    Map<String, dynamic> data,
    String docId,
    String barcode,
  ) {
    final variants = data['variants'];
    final candidates = variants is List ? variants : const [];

    Map<String, dynamic>? matchedVariant;
    for (final candidate in candidates) {
      if (candidate is Map) {
        final variant = Map<String, dynamic>.from(candidate);
        if (variant['barcode']?.toString().trim() == barcode) {
          matchedVariant = variant;
          break;
        }
      }
    }

    if (matchedVariant == null) return null;

    final variant = matchedVariant;
    final dynamic priceValue =
        variant['sellingPrice'] ??
        variant['price'] ??
        0.0;
    final dynamic stockValue = variant['stock'] ?? 0;
    final double price = priceValue is num
        ? priceValue.toDouble()
        : double.tryParse(priceValue.toString()) ?? 0.0;
    final int stock = stockValue is num
        ? stockValue.toInt()
        : int.tryParse(stockValue.toString()) ?? 0;

    return Product(
      id: docId,
      barcode: barcode,
      name: data['name']?.toString() ??
          data['productName']?.toString() ??
          data['title']?.toString() ??
          'Unnamed Product',
      price: price,
      stock: stock,
      sku: variant['sku']?.toString() ?? docId,
      imageUrl: data['imageUrls'] is List && (data['imageUrls'] as List).isNotEmpty
          ? (data['imageUrls'] as List)[0]?.toString()
          : null,
      storeId: data['storeId']?.toString() ?? 'STORE_001',
    );
  }

  factory Product.fromJson(Map<String, dynamic> json, String docId) {
    final variant = _primaryVariant(json['variants']);
    final images = json['imageUrls'] is List ? json['imageUrls'] as List : const [];
    return Product(
      id: docId,
      barcode: variant['barcode']?.toString() ?? '',
      name: json['name']?.toString() ?? 'Unnamed Product',
      price: ((variant['sellingPrice'] ?? variant['price'] ?? 0.0) as num).toDouble(),
      stock: ((variant['stock'] ?? 0) as num).toInt(),
      sku: variant['sku']?.toString() ?? docId,
      imageUrl: images.isNotEmpty ? images[0]?.toString() : null,
      storeId: json['storeId']?.toString() ?? 'STORE_001',
    );
  }

  Map<String, dynamic> toMap() {
    return {
      'barcode': barcode,
      'name': name,
      'price': price,
      'stock': stock,
      'sku': sku,
      'imageUrl': imageUrl,
      'storeId': storeId,
    };
  }
}
