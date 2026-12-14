@smoke @story-ACME-1
Feature: Core navigation
  Shoppers can move between the main pages and find products.

  @TC-ACME-TC-0001 @priority-high
  Scenario: Primary navigation reaches the catalog
    Given I am on the home page
    When I click "Catalog"
    Then I should see the "Catalog" heading
    And the URL should contain "/catalog"

  @TC-ACME-TC-0002 @regression
  Scenario: Searching the catalog shows matching products
    Given I open the "/catalog" page
    When I fill "Search products" with "mug"
    And I click the "Search" button
    Then I should see "TestForge Mug"

  @TC-ACME-TC-0003 @api
  Scenario: Health endpoint responds
    When I send a GET request to "/api/health"
    Then the response status should be 200
    And the response field "status" should equal "ok"
