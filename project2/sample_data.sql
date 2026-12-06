-- =====================================================================
-- DSE 6100 Project 2 - Sample data
-- =====================================================================

-- ---------------------------------------------------------------------
-- Catalog
-- ---------------------------------------------------------------------
INSERT INTO FlooringCategory (categoryName) VALUES
('hardwood'), ('engineered wood'), ('laminate'), ('vinyl plank'),
('ceramic tile'), ('porcelain tile'), ('carpet'), ('other');

INSERT INTO Pattern (patternName) VALUES
('straight'), ('diagonal'), ('herringbone');

INSERT INTO FlooringProduct
(productID, productName, manufacturer, materialStyle, color, unitPrice, pricingUnit, lengthIn, widthIn, sqFtPerBox, description, categoryName) VALUES
(1, 'Oak Plank',                'Bruce',   'Solid red oak',      'Natural',   4.00, 'sq_ft', NULL,  NULL,  NULL,  '3/4 in. solid hardwood plank', 'hardwood'),
(2, 'Maple Plank',              'Bruce',   'Solid maple',        'Honey',     4.50, 'sq_ft', NULL,  NULL,  NULL,  '3/4 in. solid maple plank',    'hardwood'),
(3, 'Hickory Engineered Plank', 'Shaw',    'Engineered hickory', 'Saddle',    3.75, 'sq_ft', NULL,  NULL,  NULL,  'Click-lock engineered plank',  'engineered wood'),
(4, 'Coastal Laminate',         'Pergo',   'Laminate',           'Gray',      2.25, 'sq_ft', NULL,  NULL,  NULL,  'Water-resistant laminate',     'laminate'),
(5, 'LuxeCore LVP',             'COREtec', 'Luxury vinyl plank', 'Driftwood', 3.10, 'sq_ft', NULL,  NULL,  NULL,  'Waterproof rigid-core vinyl',  'vinyl plank'),
(6, 'Matte Porcelain Tile',     'Daltile', 'Matte porcelain',    'White',     5.50, 'sq_ft', 24.00, 12.00, NULL,  '24 x 12 in. rectified tile',   'porcelain tile'),
(7, 'Glazed Ceramic Tile',      'MSI',     'Glazed ceramic',     'Beige',    28.00, 'box',   12.00, 12.00, 10.00, 'Sold in boxes of 10 sq ft',    'ceramic tile'),
(8, 'Plush Carpet',             'Mohawk',  'Nylon',              'Navy',      3.00, 'sq_ft', NULL,  NULL,  NULL,  'Stain-resistant plush carpet', 'carpet');

-- ---------------------------------------------------------------------
-- Addresses and clients
-- ---------------------------------------------------------------------
INSERT INTO Address (addressID, street, city, state, postalCode) VALUES
(1,  '1200 Woodward Ave', 'Detroit',    'MI', '48226'),
(2,  '45 Oak St',         'Ferndale',   'MI', '48220'),
(3,  '780 Maple Rd',      'Troy',       'MI', '48083'),
(4,  '15 Cass Ave',       'Detroit',    'MI', '48201'),
(5,  '220 Lake Dr',       'Novi',       'MI', '48375'),
(6,  '9 Elm Ct',          'Dearborn',   'MI', '48124'),
(7,  '310 Pine St',       'Royal Oak',  'MI', '48067'),
(8,  '66 Grand River Ave','Livonia',    'MI', '48152'),
(9,  '500 Hill St',       'Ann Arbor',  'MI', '48104'),
(10, '12 River Rd',       'Warren',     'MI', '48093'),
(11, '88 Cedar Ln',       'Southfield', 'MI', '48075');

-- Maria and James share address 1 (two clients, one address).
-- Passwords: each client's first name + Pass2026 (e.g. MariaPass2026), stored as PBKDF2 hashes.
INSERT INTO Client
(clientID, firstName, lastName, phoneNumber, email, passwordHash, cardNumber, cardCVV, cardExpiration, addressID) VALUES
(1,  'Maria',  'Lopez',  '313-555-0101', 'maria.lopez@example.com',  '1610e5e72f310c31d1f4c42c37edc0b2:10000:71f98f506776f5a56a388d8d3909b60e8765756144e250921bda378524b05790115a25bf909f0ea7b6fc737314abe6d6783f3b352e878ab300770bee6354ef01',  '4111111111111111', '123',  '2028-05-31', 1),
(2,  'James',  'Chen',   '313-555-0102', 'james.chen@example.com',   '451226992f520db104d9cc10ee973b40:10000:e6d8ddf531917668db2bb88bed218d1f05461e465011d699458f105a7921abea8fd3ba52918e0b1090d9fa78545a5a4d9d85b196e47146818210434e253739ea',  '5555555555554444', '456',  '2027-11-30', 1),
(3,  'Priya',  'Shah',   '248-555-0103', 'priya.shah@example.com',   'de9e4e64076e000e6db602b08208565f:10000:b97487ea1ca570bccc370131da26ae34cdc465ac954fa25fa70e985b75f6bc7d061763dcc57006264dde73c7d5520f56353b6e9ac74e3df78674571842eafbb0',  '4012888888881881', '789',  '2029-01-31', 3),
(4,  'Tom',    'Baker',  '313-555-0104', 'tom.baker@example.com',    'a94c87c8022f991730312a0b7b3165de:10000:810d6325b0a8874d34397e34264adc8c9f10a70b94607c41def83e795eef089e55975ca399f9ed2809cbdff6da968b4bfdda327c2914b1674ee2ecca937d0182',  '378282246310005',  '1234', '2027-08-31', 4),
(5,  'Aisha',  'Khan',   '248-555-0105', 'aisha.khan@example.com',   'f3aaebd41d88623eee4891861557d824:10000:b3b2e8f8bc4a08cd48e518555468d67aec094016492b3d66a8b9fbfccededdb11bb77609bb212bb0190c9a7ee5e1a1c92bdc95c54005fb77d70a427088221d47',  '6011111111111117', '012',  '2028-02-29', 5),
(6,  'Luis',   'Garcia', '313-555-0106', 'luis.garcia@example.com',  'edf4249234dcad039ba4ec2b7df8dcd9:10000:caec7d7be9e50a1a8a48f85c795273fe8f85b4c21feb20ea3ad4a51aacb970427d2b63efc379cae65af533af4f192a84f02462bd9506b3fb25c76ad1e3a569b4',  '4242424242424242', '321',  '2027-06-30', 6),
(7,  'Emma',   'Wilson', '248-555-0107', 'emma.wilson@example.com',  '1a1e768a90f6cfa8627096f705d87f36:10000:fb457cd7998897f1d47e26e06357a52130307f52ec3a65c8d50a9a28ba5335f9353ccb1cf0f82ab4561496c6283ade2a1f1b8cc08e91de5ca82df9f90bb35972',  '5105105105105100', '654',  '2028-09-30', 7),
(8,  'Noah',   'Patel',  '734-555-0108', 'noah.patel@example.com',   '2095e193cb5f7c55a5e61d95644f2dcc:10000:b34156fe41bed73b33dad9aa5f9ed97b27919a0b7ad51aaa82235b491a57030d9325e32b06698d41a25e1e6ff90009b3225a7dd3c5576c84ba215fdae2e13a29',  '4000056655665556', '987',  '2029-03-31', 8),
(9,  'Olivia', 'Brown',  '734-555-0109', 'olivia.brown@example.com', 'd546965ab8749b02fc656e55e4247738:10000:d92d282530a47c0bc697bc7fcf9f711395466df7c1dfd38b59061e1afa79425fb77fea1b35d8db02b9d59461797b73706a3e569413c922eb9467a07a5f17a56f',  '3530111333300000', '147',  '2027-12-31', 9),
(10, 'Daniel', 'Kim',    '586-555-0110', 'daniel.kim@example.com',   '948ce92d942e0b67c2ed3b5c4551e118:10000:cc9773eac12e8504bb7c2caf1530da6dd222fd7f5c01b82fe675d9777f9e38d6463eb1355ea662ce03ffaa1ab914f59a075e5793c134d6a3c257af26850e32d2', '6011000990139424', '258',  '2028-07-31', 10);

-- Anna Johnson, the contractor. Her email matches CONTRACTOR in Backend/.env, which gives her the
-- contractor role at sign-in. The other values are sample data. Password: AnnaAdmin2026
INSERT INTO Address (addressID, street, city, state, postalCode) VALUES
(12, '400 Main St', 'Birmingham', 'MI', '48009');

INSERT INTO Client
(clientID, firstName, lastName, phoneNumber, email, passwordHash, cardNumber, cardCVV, cardExpiration, addressID) VALUES
(11, 'Anna', 'Johnson', '248-555-0111', 'AnaContracting@email.com', '9eedfac5f64ca9349524beb4704b7caa:10000:e573f29c21b606c441a1f3426e58eb148c6b46704d39475cb893c74dccdbbe0979ec831210ae3319145288d6af6b425cbeac05936c4cab4669fe431f65ae9eaf', '4000000000000002', '369', '2029-06-30', 12);

-- ---------------------------------------------------------------------
-- Flooring requests, photos and rooms
-- ---------------------------------------------------------------------
INSERT INTO FlooringRequest
(requestID, clientID, serviceAddressID, preferredStartDate, preferredEndDate, proposedBudget, notes, status, rejectionReason) VALUES
(1,  1,  1,  CURDATE() - INTERVAL 125 DAY, CURDATE() - INTERVAL 105 DAY, 3500.00, 'Please avoid Mondays.',                    'completed',   NULL),
(2,  1,  2,  CURDATE() - INTERVAL 75 DAY,  NULL,                         5500.00, 'Rental property; tenant moves out first.', 'completed',   NULL),
(3,  2,  1,  CURDATE() - INTERVAL 95 DAY,  CURDATE() - INTERVAL 80 DAY,  4000.00, 'I have two dogs.',                         'completed',   NULL),
(4,  4,  4,  CURDATE() - INTERVAL 60 DAY,  NULL,                         1500.00, 'Home office; quiet hours after 3 pm.',    'rejected',    'The requested start date is fully booked.'),
(5,  4,  11, CURDATE() - INTERVAL 40 DAY,  NULL,                          900.00, 'Den in my parents'' house.',               'cancelled',   NULL),
(6,  4,  4,  CURDATE() + INTERVAL 20 DAY,  CURDATE() + INTERVAL 30 DAY,  1200.00, 'Just getting estimates for now.',          'negotiating', NULL),
(7,  5,  5,  CURDATE() - INTERVAL 115 DAY, CURDATE() - INTERVAL 100 DAY, 9000.00, 'Finished basement; sump pump in corner.',                                       'completed',   NULL),
(8,  5,  5,  CURDATE() - INTERVAL 65 DAY,  CURDATE() - INTERVAL 55 DAY,  1800.00, 'Guest bedroom.',                                       'completed',   NULL),
(9,  6,  6,  CURDATE() - INTERVAL 55 DAY,  NULL,                          900.00, 'Small bathroom.',                          'completed',   NULL),
(10, 8,  8,  CURDATE() + INTERVAL 10 DAY,  CURDATE() + INTERVAL 20 DAY,  2500.00, 'Please call before arriving.',                                       'accepted',    NULL),
(11, 9,  9,  CURDATE() - INTERVAL 85 DAY,  CURDATE() - INTERVAL 75 DAY,  2500.00, 'Matching the oak in the hallway if possible.',                                       'completed',   NULL),
(12, 10, 10, CURDATE() - INTERVAL 30 DAY,  NULL,                         1000.00, 'Want artificial turf on the patio.',                                       'rejected',    'We do not install the requested flooring type.'),
(13, 10, 10, CURDATE() + INTERVAL 15 DAY,  CURDATE() + INTERVAL 25 DAY,   800.00, 'Budget is tight; open to cheaper options.',                                       'negotiating', NULL);

INSERT INTO Photo (photoID, requestID, filePath) VALUES
(1, 1, 'assets/photos/sample-request1-kitchen.jpg'),
(2, 1, 'assets/photos/sample-request1-hallway.jpg'),
(3, 7, 'assets/photos/sample-request7-basement.jpg');

-- Each room has a desired product OR a desired category, never both.
INSERT INTO RoomArea
(requestID, roomName, squareFootage, currentFlooringType, removalRequired, desiredProductID, desiredCategoryName, patternName) VALUES
(1,  'Kitchen',     300, 'Vinyl',    TRUE,  1,    NULL,       'straight'),
(1,  'Hallway',     120, 'Carpet',   TRUE,  1,    NULL,       'straight'),
(2,  'Living Room', 900, 'Carpet',   FALSE, 5,    NULL,       'straight'),
(3,  'Kitchen',     500, 'Linoleum', TRUE,  1,    NULL,       'herringbone'),
(4,  'Office',      200, 'Carpet',   FALSE, NULL, 'hardwood', 'straight'),
(5,  'Den',         200, 'Hardwood', FALSE, NULL, 'carpet',   NULL),
(6,  'Kitchen',     150, 'Vinyl',    TRUE,  6,    NULL,       'diagonal'),
(7,  'Basement',    900, 'Concrete', FALSE, 6,    NULL,       'straight'),
(8,  'Bedroom',     400, 'Carpet',   TRUE,  4,    NULL,       'straight'),
(9,  'Bathroom',     80, 'Tile',     TRUE,  7,    NULL,       'diagonal'),
(10, 'Living Room', 350, 'Carpet',   TRUE,  3,    NULL,       'diagonal'),
(11, 'Dining Room', 300, 'Subfloor', FALSE, 2,    NULL,       'herringbone'),
(12, 'Patio',       150, 'Concrete', FALSE, NULL, 'other',    NULL),
(13, 'Bedroom',     250, 'Hardwood', FALSE, NULL, 'carpet',   NULL);

-- ---------------------------------------------------------------------
-- Quotes and quote items
-- ---------------------------------------------------------------------
INSERT INTO Quote
(quoteID, requestID, createdAt, proposedStartDate, proposedEndDate, note, status, acceptedAt) VALUES
(1,  1,  NOW() - INTERVAL 124 DAY, CURDATE() - INTERVAL 104 DAY, CURDATE() - INTERVAL 101 DAY, 'Includes removal of old flooring.', 'superseded', NULL),
(2,  1,  NOW() - INTERVAL 121 DAY, CURDATE() - INTERVAL 104 DAY, CURDATE() - INTERVAL 101 DAY, 'Revised: lower labor rate.',        'accepted',   NOW() - INTERVAL 120 DAY),
(3,  2,  NOW() - INTERVAL 72 DAY,  CURDATE() - INTERVAL 55 DAY,  CURDATE() - INTERVAL 51 DAY,  'Includes underlayment.',          'accepted',   NOW() - INTERVAL 70 DAY),
(4,  3,  NOW() - INTERVAL 92 DAY,  CURDATE() - INTERVAL 78 DAY,  CURDATE() - INTERVAL 75 DAY,  'Herringbone adds labor time.',      'accepted',   NOW() - INTERVAL 90 DAY),
(5,  5,  NOW() - INTERVAL 38 DAY,  CURDATE() - INTERVAL 20 DAY,  NULL,                         'Carpet installed over existing hardwood.', 'rejected',   NULL),
(6,  6,  NOW() - INTERVAL 3 DAY,   CURDATE() + INTERVAL 22 DAY,  CURDATE() + INTERVAL 24 DAY,  'Tile needs 15% waste for diagonal cuts.', 'pending',    NULL),
(7,  7,  NOW() - INTERVAL 112 DAY, CURDATE() - INTERVAL 100 DAY, CURDATE() - INTERVAL 95 DAY,  'Underlayment included for the concrete slab.', 'accepted',   NOW() - INTERVAL 110 DAY),
(8,  8,  NOW() - INTERVAL 62 DAY,  CURDATE() - INTERVAL 42 DAY,  CURDATE() - INTERVAL 40 DAY,  'Old carpet removal included.',    'accepted',   NOW() - INTERVAL 60 DAY),
(9,  9,  NOW() - INTERVAL 52 DAY,  CURDATE() - INTERVAL 22 DAY,  CURDATE() - INTERVAL 20 DAY,  'Sold by the box; 9 boxes needed.', 'accepted',   NOW() - INTERVAL 50 DAY),
(10, 10, NOW() - INTERVAL 4 DAY,   CURDATE() + INTERVAL 12 DAY,  CURDATE() + INTERVAL 14 DAY,  'Diagonal layout.',                'accepted',   NOW() - INTERVAL 2 DAY),
(11, 11, NOW() - INTERVAL 82 DAY,  CURDATE() - INTERVAL 67 DAY,  CURDATE() - INTERVAL 65 DAY,  'Seasonal discount applied.',      'accepted',   NOW() - INTERVAL 80 DAY),
(12, 13, NOW() - INTERVAL 5 DAY,   CURDATE() + INTERVAL 16 DAY,  NULL,                         'Plush carpet; see items for the breakdown.', 'countered',  NULL);

-- quantity and lineTotal are calculated by the database.
INSERT INTO QuoteItem
(quoteID, lineNumber, itemType, description, baseQuantity, wastePct, unitPrice, productID) VALUES
(1,  1, 'material',     'Oak Plank - Kitchen and Hallway',          420, 10,   4.00, 1),
(1,  2, 'labor',        'Installation',                             420,  0,   2.00, NULL),
(1,  3, 'removal',      'Remove old flooring',                      420,  0,   0.75, NULL),
(1,  4, 'delivery',     'Delivery',                                   1,  0,  75.00, NULL),
(2,  1, 'material',     'Oak Plank - Kitchen and Hallway',          420, 10,   4.00, 1),
(2,  2, 'labor',        'Installation',                             420,  0,   1.80, NULL),
(2,  3, 'removal',      'Remove old flooring',                      420,  0,   0.75, NULL),
(2,  4, 'delivery',     'Delivery',                                   1,  0,  75.00, NULL),
(3,  1, 'material',     'LuxeCore LVP - Living Room',               900, 10,   3.10, 5),
(3,  2, 'labor',        'Installation',                             900,  0,   1.50, NULL),
(3,  3, 'underlayment', 'Underlayment',                             900,  0,   0.40, NULL),
(4,  1, 'material',     'Oak Plank - Kitchen',                      500, 10,   4.00, 1),
(4,  2, 'labor',        'Installation (herringbone)',               500,  0,   1.80, NULL),
(4,  3, 'removal',      'Remove old flooring',                      500,  0,   0.75, NULL),
(5,  1, 'material',     'Plush Carpet - Den',                       200,  5,   3.00, 8),
(5,  2, 'labor',        'Installation',                             200,  0,   1.00, NULL),
(6,  1, 'material',     'Matte Porcelain Tile - Kitchen',           150, 15,   5.50, 6),
(6,  2, 'labor',        'Installation',                             150,  0,   2.50, NULL),
(6,  3, 'removal',      'Remove old flooring',                      150,  0,   0.75, NULL),
(7,  1, 'material',     'Matte Porcelain Tile - Basement',          900, 15,   5.50, 6),
(7,  2, 'labor',        'Installation',                             900,  0,   2.50, NULL),
(7,  3, 'underlayment', 'Underlayment',                             900,  0,   0.40, NULL),
(8,  1, 'material',     'Coastal Laminate - Bedroom',               400, 10,   2.25, 4),
(8,  2, 'labor',        'Installation',                             400,  0,   1.20, NULL),
(8,  3, 'removal',      'Remove old carpet',                        400,  0,   0.50, NULL),
(9,  1, 'material',     'Glazed Ceramic Tile - Bathroom (boxes)',     8, 10,  28.00, 7),
(9,  2, 'labor',        'Installation',                              80,  0,   3.00, NULL),
(9,  3, 'removal',      'Remove old tile',                           80,  0,   1.00, NULL),
(10, 1, 'material',     'Hickory Engineered Plank - Living Room',   350,  8,   3.75, 3),
(10, 2, 'labor',        'Installation (diagonal)',                  350,  0,   1.80, NULL),
(10, 3, 'removal',      'Remove old carpet',                        350,  0,   0.50, NULL),
(10, 4, 'delivery',     'Delivery',                                   1,  0,  75.00, NULL),
(11, 1, 'material',     'Maple Plank - Dining Room',                300, 10,   4.50, 2),
(11, 2, 'labor',        'Installation (herringbone)',               300,  0,   1.80, NULL),
(11, 3, 'discount',     'Seasonal discount',                          1,  0, -100.00, NULL),
(12, 1, 'material',     'Plush Carpet - Bedroom',                   250,  5,   3.00, 8),
(12, 2, 'labor',        'Installation',                             250,  0,   1.00, NULL);

-- ---------------------------------------------------------------------
-- Orders and actual material used
-- ---------------------------------------------------------------------
INSERT INTO InstallationOrder
(orderID, quoteID, actualInstallationDate, completionDate, status, completionNotes) VALUES
(1, 2,  CURDATE() - INTERVAL 103 DAY, CURDATE() - INTERVAL 100 DAY, 'completed', 'Installed as planned.'),
(2, 3,  CURDATE() - INTERVAL 54 DAY,  CURDATE() - INTERVAL 50 DAY,  'completed', 'Subfloor repair needed in one corner.'),
(3, 4,  CURDATE() - INTERVAL 78 DAY,  CURDATE() - INTERVAL 75 DAY,  'completed', 'Herringbone cuts used extra material.'),
(4, 7,  CURDATE() - INTERVAL 100 DAY, CURDATE() - INTERVAL 95 DAY,  'completed', 'Moisture barrier added before tiling.'),
(5, 8,  CURDATE() - INTERVAL 42 DAY,  CURDATE() - INTERVAL 40 DAY,  'completed', 'Uneven floor required extra material.'),
(6, 9,  CURDATE() - INTERVAL 22 DAY,  CURDATE() - INTERVAL 20 DAY,  'completed', 'Small bathroom; finished in one day.'),
(7, 10, NULL,                         NULL,                         'scheduled', NULL),
(8, 11, CURDATE() - INTERVAL 67 DAY,  CURDATE() - INTERVAL 65 DAY,  'completed', 'Client approved the finish.');

-- Estimated quantities (from the quote items, with waste):
-- order 1: 462, order 2: 990, order 3: 550, order 4: 1035, order 5: 440,
-- order 6: 8.8 boxes, order 8: 330
INSERT INTO OrderMaterialUsage (orderID, productID, installedSqFt, actualQuantityUsed) VALUES
(1, 1, 420,  460),     -- under the estimate
(2, 5, 900,  990),     -- exactly the estimate
(3, 1, 500,  620),     -- 12.7% over (query 7)
(4, 6, 900, 1000),     -- under the estimate
(5, 4, 400,  500),     -- 13.6% over (query 7)
(6, 7,  80,    9),     -- 2.3% over (boxes)
(8, 2, 300,  360);     -- 9.1% over, just under the 10% cutoff

-- ---------------------------------------------------------------------
-- Bills, bill items and payments
-- ---------------------------------------------------------------------
INSERT INTO Bill (billID, orderID, generatedAt, status) VALUES
(1, 1, NOW() - INTERVAL 98 DAY, 'unpaid'),
(2, 2, NOW() - INTERVAL 48 DAY, 'superseded'),   -- replaced by bill 3 after a dispute
(3, 2, NOW() - INTERVAL 45 DAY, 'unpaid'),
(4, 3, NOW() - INTERVAL 73 DAY, 'unpaid'),
(5, 4, NOW() - INTERVAL 90 DAY, 'unpaid'),
(6, 5, NOW() - INTERVAL 30 DAY, 'unpaid'),       -- stays unpaid (overdue)
(7, 6, NOW() - INTERVAL 10 DAY, 'disputed'),     -- under dispute (overdue)
(8, 8, NOW() - INTERVAL 63 DAY, 'unpaid');

-- lineTotal is calculated by the database.
INSERT INTO BillItem (billID, lineNumber, itemType, description, quantity, unitPrice) VALUES
(1, 1, 'material',            'Oak Plank - Kitchen and Hallway',          462,  4.00),
(1, 2, 'labor',               'Installation',                             420,  1.80),
(1, 3, 'removal',             'Remove old flooring',                      420,  0.75),
(1, 4, 'delivery',            'Delivery',                                   1, 75.00),
(2, 1, 'material',            'LuxeCore LVP - Living Room',               990,  3.10),
(2, 2, 'labor',               'Installation',                             900,  1.50),
(2, 3, 'underlayment',        'Underlayment',                             900,  0.40),
(2, 4, 'subfloor_repair',     'Subfloor repair',                            1, 600.00),
(3, 1, 'material',            'LuxeCore LVP - Living Room',               990,  3.10),
(3, 2, 'labor',               'Installation',                             900,  1.50),
(3, 3, 'underlayment',        'Underlayment',                             900,  0.40),
(3, 4, 'subfloor_repair',     'Subfloor repair (revised)',                  1, 300.00),
(4, 1, 'material',            'Oak Plank - Kitchen',                      550,  4.00),
(4, 2, 'labor',               'Installation (herringbone)',               500,  1.80),
(4, 3, 'removal',             'Remove old flooring',                      500,  0.75),
(4, 4, 'additional_material', 'Extra Oak Plank for herringbone cuts',      70,  4.00),
(5, 1, 'material',            'Matte Porcelain Tile - Basement',         1035,  5.50),
(5, 2, 'labor',               'Installation',                             900,  2.50),
(5, 3, 'underlayment',        'Underlayment',                             900,  0.40),
(6, 1, 'material',            'Coastal Laminate - Bedroom',               440,  2.25),
(6, 2, 'labor',               'Installation',                             400,  1.20),
(6, 3, 'removal',             'Remove old carpet',                        400,  0.50),
(6, 4, 'additional_material', 'Extra laminate for uneven floor',           60,  2.25),
(7, 1, 'material',            'Glazed Ceramic Tile - Bathroom (boxes)',     9, 28.00),
(7, 2, 'labor',               'Installation',                              80,  3.00),
(7, 3, 'removal',             'Remove old tile',                           80,  1.00),
(7, 4, 'charge',              'Disposal fee',                               1, 150.00),
(8, 1, 'material',            'Maple Plank - Dining Room',                330,  4.50),
(8, 2, 'labor',               'Installation (herringbone)',               300,  1.80),
(8, 3, 'discount',            'Seasonal discount',                          1, -100.00);

-- Each payment marks its bill 'paid' (trigger).
INSERT INTO Payment (billID, paidAt) VALUES
(1, NOW() - INTERVAL 98 DAY + INTERVAL 5 HOUR),    -- paid within 24 hours
(3, NOW() - INTERVAL 45 DAY + INTERVAL 10 HOUR),   -- paid within 24 hours
(4, NOW() - INTERVAL 73 DAY + INTERVAL 20 HOUR),   -- paid within 24 hours
(5, NOW() - INTERVAL 70 DAY),                      -- paid 20 days late
(8, NOW() - INTERVAL 60 DAY);                      -- paid after 3 days

-- ---------------------------------------------------------------------
-- Negotiation history
-- ---------------------------------------------------------------------
INSERT INTO Negotiation (quoteID, billID, sender, messageText, createdAt) VALUES
(1,    NULL, 'client',     'Can the total come in under $3,000?',                     NOW() - INTERVAL 123 DAY),
(1,    NULL, 'contractor', 'I lowered the labor rate. Please see the revised quote.', NOW() - INTERVAL 121 DAY),
(5,    NULL, 'client',     'This is over my budget, so I will pass for now.',         NOW() - INTERVAL 37 DAY),
(12,   NULL, 'client',     'Can you use a less expensive carpet?',                    NOW() - INTERVAL 4 DAY),
(NULL, 2,    'client',     'The subfloor repair seems high for one corner.',          NOW() - INTERVAL 47 DAY),
(NULL, 2,    'contractor', 'Agreed. I reduced it to $300 in the revised bill.',       NOW() - INTERVAL 45 DAY),
(NULL, 7,    'client',     'The disposal fee was never mentioned in the quote.',      NOW() - INTERVAL 9 DAY);